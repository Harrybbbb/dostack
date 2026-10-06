import {
  addressedAgent,
  classifyUtterance,
  type CreateRunRequest,
  FOLLOW_UP_WINDOW_MS,
  type RunStatus,
  TERMINAL_RUN_STATUSES,
} from "@agentos/contracts";
import { ApiRequestError } from "@/lib/api/client";

export interface VoiceAgent {
  id: string;
  name: string;
}

/**
 * Who a voice session talks to: an agent, and the run it is steering (if one has started). With `agents`
 * (the voice shortcut, ADR 0016) people pick the agent by saying its name ("Desktop agent, open my notes");
 * `agent` is then the one they're talking to so far, or null until a request names one or DoStack picks one.
 */
export interface VoiceTarget {
  workspaceId: string;
  agent: VoiceAgent | null;
  runId: string | null;
  agents?: readonly VoiceAgent[];
}

export interface VoiceApi {
  /** The run's status and its agent (which may change once: a request that named none is handed to one). */
  runStatus(workspaceId: string, runId: string): Promise<{ status: RunStatus; agent: VoiceAgent }>;
  /** Interrupts a run; rejects with a 409 `ApiRequestError` once the run has finished. */
  sendMessage(workspaceId: string, runId: string, text: string): Promise<void>;
  /** `agentId` null: nobody named an agent, so DoStack hands the request to the best fit. */
  startRun(
    workspaceId: string,
    agentId: string | null,
    objective: string,
    followUpOf: string | null,
    timing?: CreateRunRequest["timing"],
  ): Promise<{ id: string; agent: VoiceAgent }>;
  cancelRun(workspaceId: string, runId: string): Promise<void>;
  /** The run's oldest pending approval, if any. */
  pendingApproval(workspaceId: string, runId: string): Promise<{ id: string; summary: string } | null>;
  decide(workspaceId: string, approvalId: string, decision: "approve" | "reject"): Promise<void>;
}

export type VoiceOutcome =
  | { kind: "started"; runId: string; text: string }
  | { kind: "sent"; runId: string; text: string }
  | { kind: "stopped"; runId: string }
  | { kind: "decided"; decision: "approve" | "reject"; summary: string }
  /** Only an agent's name was said: what comes next goes to it. */
  | { kind: "addressed"; agent: VoiceAgent }
  /** A new request: hold it until the person has finished their sentence, then call `start`. */
  | { kind: "new"; text: string }
  | { kind: "ignored" };

const finished = (error: unknown) =>
  error instanceof ApiRequestError && error.status === 409 && ["RUN_FINISHED", "RUN_STOPPING"].includes(error.code);

/**
 * What each spoken phrase does, in the order spoken:
 * - while a run is going, a phrase steers it at once ("actually, use Safari");
 * - otherwise it's a new request: the caller batches phrases until the person pauses, then `start`s one run
 *   with the whole sentence. A request right after a run finished continues it (`followUpOf`), so
 *   answering its question ("call it portfolio") works;
 * - a bare "yes, go ahead" / "no" decides an approval the run is waiting on; a bare "stop" cancels it.
 */
export class VoiceDispatcher {
  private chain: Promise<unknown> = Promise.resolve();
  /** The last run this session started or steered (and its agent); kept after it finishes, for follow-ups. */
  private last: { runId: string; agentId: string; at: number } | null = null;

  constructor(
    private readonly api: VoiceApi,
    private readonly target: () => VoiceTarget | null,
    private readonly onRun: (runId: string | null) => void,
    private readonly now: () => number = Date.now,
    /** The agent the session talks to changed (named by the person, or picked by DoStack). */
    private readonly onAgent: (agent: VoiceAgent) => void = () => undefined,
  ) {}

  private remember(runId: string, agentId: string): void {
    this.last = { runId, agentId, at: this.now() };
  }

  /** The run a new request may continue: only the same agent's, and only a recent one. */
  private previousFor(agentId: string | undefined): string | null {
    const last = this.last;
    return last && last.agentId === agentId && this.now() - last.at < FOLLOW_UP_WINDOW_MS ? last.runId : null;
  }

  /** The agent a request names (when the session lets people pick one by name), and the request without it. */
  private address(target: VoiceTarget, text: string): { agent: VoiceAgent; text: string } | null {
    return target.agents ? addressedAgent(text, target.agents) : null;
  }

  handle(phrase: string): Promise<VoiceOutcome> {
    return this.serial(() => this.dispatch(phrase));
  }

  /** Starts one run with the whole request (batched phrases). `timing` is measured when it is sent. */
  start(text: string, timing?: () => CreateRunRequest["timing"]): Promise<VoiceOutcome> {
    return this.serial(async () => {
      const target = this.target();
      if (!target) return { kind: "ignored" } as const;
      const addressed = this.address(target, text);
      if (addressed && !addressed.text) {
        this.onAgent(addressed.agent);
        return { kind: "addressed", agent: addressed.agent } as const;
      }
      const agent = addressed?.agent ?? target.agent;
      const objective = addressed?.text ?? text;
      const previous = this.previousFor(agent?.id);
      const run = await this.api.startRun(target.workspaceId, agent?.id ?? null, objective, previous, timing?.());
      this.remember(run.id, run.agent.id);
      if (run.agent.id !== target.agent?.id) this.onAgent(run.agent);
      this.onRun(run.id);
      return { kind: "started", runId: run.id, text: objective } as const;
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async live(target: VoiceTarget): Promise<string | null> {
    if (!target.runId) return null;
    const { status, agent } = await this.api.runStatus(target.workspaceId, target.runId);
    this.remember(target.runId, agent.id);
    // A request that named no agent may have been handed to another one since it started.
    if (agent.id !== target.agent?.id) this.onAgent(agent);
    return TERMINAL_RUN_STATUSES.includes(status) || status === "CANCEL_REQUESTED" ? null : target.runId;
  }

  private async dispatch(phrase: string): Promise<VoiceOutcome> {
    const target = this.target();
    const command = classifyUtterance(phrase);
    if (!target || command.kind === "ignore") return { kind: "ignored" };
    const runId = await this.live(target);
    // Naming another agent mid-run starts a new request for that agent instead of steering this run.
    if (command.kind === "say") {
      const addressed = this.address(target, command.text);
      if (addressed && addressed.agent.id !== (this.target()?.agent?.id ?? target.agent?.id)) {
        return { kind: "new", text: command.text };
      }
    }

    if (command.kind === "stop") {
      if (!runId) return { kind: "ignored" };
      try {
        await this.api.cancelRun(target.workspaceId, runId);
      } catch (error) {
        if (!finished(error)) throw error;
      }
      this.last = null; // after "stop", what's said next starts fresh
      this.onRun(null);
      return { kind: "stopped", runId };
    }

    if ((command.kind === "approve" || command.kind === "reject") && runId) {
      const approval = await this.api.pendingApproval(target.workspaceId, runId);
      if (approval) {
        await this.api.decide(target.workspaceId, approval.id, command.kind);
        return { kind: "decided", decision: command.kind, summary: approval.summary };
      }
    }
    // A bare "yes"/"no" with nothing to decide and nothing to continue is just noise.
    if ((command.kind === "approve" || command.kind === "reject") && !runId && !this.previousFor(target.agent?.id)) {
      return { kind: "ignored" };
    }

    if (runId) {
      try {
        await this.api.sendMessage(target.workspaceId, runId, command.text);
        return { kind: "sent", runId, text: command.text };
      } catch (error) {
        if (!finished(error)) throw error;
      }
    }
    return { kind: "new", text: command.text };
  }
}
