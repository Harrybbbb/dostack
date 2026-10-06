import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  type RegisterRunnerRequest,
  registerRunnerRequestSchema,
  type Runner,
  type RunnerHeartbeat,
  runnerHeartbeatSchema,
  type RunnerProgress,
  runnerProgressSchema,
  type RunnerResult,
  runnerResultSchema,
} from "@agentos/contracts";
import { type Request, type Response } from "express";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { Public } from "../auth/auth.decorators";
import { type WorkspaceMembership, WorkspaceAccessGuard } from "../workspaces/workspace-access.guard";
import { CurrentMembership } from "../workspaces/workspace.decorators";
import { type RunnerRequest, RunnerAuthGuard } from "./runner-auth.guard";
import { RunnersService } from "./runners.service";

const idPipe = (code: string, message: string) =>
  new ParseUUIDPipe({ exceptionFactory: () => new NotFoundException({ code, message }) });

/** Managing runners: any member registers their own; creator or admins revoke. */
@Controller("workspaces/:workspaceId/runners")
@UseGuards(WorkspaceAccessGuard)
export class WorkspaceRunnersController {
  constructor(private readonly runners: RunnersService) {}

  @Get()
  list(@CurrentMembership() membership: WorkspaceMembership): Promise<{ items: Runner[] }> {
    return this.runners.list(membership);
  }

  @Post()
  register(
    @CurrentMembership() membership: WorkspaceMembership,
    @Body(new ZodValidationPipe(registerRunnerRequestSchema)) body: RegisterRunnerRequest,
  ): Promise<{ runner: Runner; token: string }> {
    return this.runners.register(membership, body);
  }

  @Delete(":runnerId")
  @HttpCode(204)
  async revoke(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("runnerId", idPipe("RUNNER_NOT_FOUND", "Runner not found.")) runnerId: string,
  ): Promise<void> {
    await this.runners.revoke(membership, runnerId);
  }
}

/** The runner protocol. Authenticated with the runner's own token, not a user session. */
@Public()
@Controller("runner")
@UseGuards(RunnerAuthGuard)
export class RunnerProtocolController {
  constructor(private readonly runners: RunnersService) {}

  @Post("heartbeat")
  @HttpCode(200)
  heartbeat(
    @Req() req: RunnerRequest,
    @Body(new ZodValidationPipe(runnerHeartbeatSchema)) body: RunnerHeartbeat,
  ): Promise<{ ok: true }> {
    return this.runners.heartbeat(req.runner!, body);
  }

  /** 200 with an action, or 204 after ~25s with nothing to do (call again). */
  @Post("claim")
  async claim(@Req() req: RunnerRequest & Request, @Res() res: Response): Promise<void> {
    let closed = false;
    req.on("close", () => (closed = true));
    const action = await this.runners.claim(req.runner!, () => closed);
    if (closed) return;
    if (action) res.status(200).json(action);
    else res.status(204).end();
  }

  @Post("actions/:actionId/progress")
  @HttpCode(200)
  progress(
    @Req() req: RunnerRequest,
    @Param("actionId", idPipe("ACTION_NOT_FOUND", "Action not found.")) actionId: string,
    @Body(new ZodValidationPipe(runnerProgressSchema)) body: RunnerProgress,
  ): Promise<{ ok: true }> {
    return this.runners.progress(req.runner!, actionId, body);
  }

  @Post("actions/:actionId/result")
  @HttpCode(200)
  result(
    @Req() req: RunnerRequest,
    @Param("actionId", idPipe("ACTION_NOT_FOUND", "Action not found.")) actionId: string,
    @Body(new ZodValidationPipe(runnerResultSchema)) body: RunnerResult,
  ): Promise<{ ok: true }> {
    return this.runners.result(req.runner!, actionId, body);
  }
}
