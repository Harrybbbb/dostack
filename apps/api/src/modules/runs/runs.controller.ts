import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  type CreateRunRequest,
  createRunRequestSchema,
  isTerminalRunStatus,
  type Page,
  type Run,
  type RunEvent,
  type RunEventsQuery,
  runEventsQuerySchema,
  type RunListQuery,
  runListQuerySchema,
  type RunMessage,
  type SendRunMessageRequest,
  sendRunMessageRequestSchema,
  type Task,
} from "@agentos/contracts";
import { type Request, type Response } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { agentNotFound } from "../agents/agents.service";
import { type WorkspaceMembership, WorkspaceAccessGuard } from "../workspaces/workspace-access.guard";
import { CurrentMembership } from "../workspaces/workspace.decorators";
import { RunStreamService } from "./run-stream.service";
import { runNotFound, RunsService } from "./runs.service";

const runIdPipe = new ParseUUIDPipe({ exceptionFactory: runNotFound });
const agentIdPipe = new ParseUUIDPipe({ exceptionFactory: agentNotFound });
const HEARTBEAT_MS = 15_000;
const STREAM_BATCH = 200;

@Controller("workspaces/:workspaceId")
@UseGuards(WorkspaceAccessGuard)
export class RunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly stream: RunStreamService,
  ) {}

  /** 201 for a new run; 200 when an idempotency key matched an existing run. */
  @Post("agents/:agentId/runs")
  async create(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("agentId", agentIdPipe) agentId: string,
    @Body(new ZodValidationPipe(createRunRequestSchema)) body: CreateRunRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Run> {
    const { run, created } = await this.runs.create(membership, agentId, body);
    res.status(created ? 201 : 200);
    return run;
  }

  /**
   * A request that names no agent (the voice hotkey, ADR 0016): DoStack hands it to the best fit. 201 for a
   * new run; 200 when an idempotency key matched an existing run.
   */
  @Post("runs")
  async createUnaddressed(
    @CurrentMembership() membership: WorkspaceMembership,
    @Body(new ZodValidationPipe(createRunRequestSchema)) body: CreateRunRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Run> {
    const { run, created } = await this.runs.createUnaddressed(membership, body);
    res.status(created ? 201 : 200);
    return run;
  }

  @Get("runs")
  list(
    @CurrentMembership() membership: WorkspaceMembership,
    @Query(new ZodValidationPipe(runListQuerySchema)) query: RunListQuery,
  ): Promise<Page<Run>> {
    return this.runs.list(membership, query);
  }

  @Get("runs/:runId")
  get(@CurrentMembership() membership: WorkspaceMembership, @Param("runId", runIdPipe) runId: string): Promise<Run> {
    return this.runs.get(membership, runId);
  }

  @Get("runs/:runId/tasks")
  tasks(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("runId", runIdPipe) runId: string,
  ): Promise<{ items: Task[] }> {
    return this.runs.tasks(membership, runId);
  }

  @Get("runs/:runId/events")
  events(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("runId", runIdPipe) runId: string,
    @Query(new ZodValidationPipe(runEventsQuerySchema)) query: RunEventsQuery,
  ): Promise<{ items: RunEvent[]; lastSequence: number }> {
    return this.runs.events(membership, runId, query);
  }

  @Post("runs/:runId/cancel")
  @HttpCode(200)
  cancel(@CurrentMembership() membership: WorkspaceMembership, @Param("runId", runIdPipe) runId: string): Promise<Run> {
    return this.runs.cancel(membership, runId);
  }

  /** Interrupts a running run with new instructions (typed or spoken). 409 once the run has finished. */
  @Post("runs/:runId/messages")
  @HttpCode(201)
  sendMessage(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("runId", runIdPipe) runId: string,
    @Body(new ZodValidationPipe(sendRunMessageRequestSchema)) body: SendRunMessageRequest,
  ): Promise<{ message: RunMessage; run: Run }> {
    return this.runs.sendMessage(membership, runId, body);
  }

  /**
   * Server-sent events. Replays events after `afterSequence` (or the
   * `Last-Event-ID` header on reconnect), then streams new ones. Each message's
   * `id` is the event sequence. Sends `event: end` once the run has finished
   * and every event was delivered. Comment heartbeats keep proxies from idling
   * the connection out and double as a polling fallback.
   */
  @Get("runs/:runId/stream")
  async streamEvents(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("runId", runIdPipe) runId: string,
    @Query(new ZodValidationPipe(runEventsQuerySchema)) query: RunEventsQuery,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const run = await this.runs.findForStream(membership, runId);
    const lastEventId = Number(req.headers["last-event-id"]);
    let cursor = Math.max(query.afterSequence, Number.isInteger(lastEventId) && lastEventId > 0 ? lastEventId : 0);

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 3000\n\n");

    let closed = false;
    let pumping = false;
    let pending = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      await unsubscribe();
      res.end();
    };
    const pump = async (): Promise<void> => {
      if (pumping) {
        pending = true;
        return;
      }
      pumping = true;
      try {
        do {
          pending = false;
          const { items, lastSequence, scanned } = await this.runs.eventsAfter(run.id, cursor, STREAM_BATCH);
          for (const event of items) {
            if (closed) return;
            res.write(`id: ${event.sequence}\nevent: run-event\ndata: ${JSON.stringify(event)}\n\n`);
          }
          cursor = lastSequence;
          if (scanned === STREAM_BATCH) pending = true;
        } while (pending && !closed);
        const status = await this.runs.status(run.id);
        if (!closed && status && isTerminalRunStatus(status)) {
          const { scanned } = await this.runs.eventsAfter(run.id, cursor, 1);
          if (scanned === 0) {
            res.write(`event: end\ndata: ${JSON.stringify({ status })}\n\n`);
            await close();
          } else {
            pending = true;
          }
        }
      } catch {
        await close();
      } finally {
        pumping = false;
        if (pending && !closed) void pump();
      }
    };

    const unsubscribe = await this.stream.subscribe(run.id, () => void pump());
    const heartbeat = setInterval(() => {
      if (closed) return;
      res.write(": ping\n\n");
      void pump();
    }, HEARTBEAT_MS);
    req.on("close", () => void close());
    await pump();
  }
}
