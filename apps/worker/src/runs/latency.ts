/**
 * Where a run's time goes, measured in milliseconds since the run was created (the moment the API
 * accepted the request). Each stage is recorded once, the first time it happens in this worker pass.
 * Written as an internal `run.latency` event when the run stops (never public, ADR 0009) and to the
 * worker log; `pnpm --filter @agentos/worker latency` reports p50/p95 from those events.
 */
export const LATENCY_STAGES = [
  /** The worker picked the run up. */
  "picked",
  /** The capability (and the fast path or model path) was chosen. */
  "routed",
  /** Tasks exist and the first one can start. */
  "planned",
  /** The first model request was sent. */
  "firstModelRequest",
  /** The model produced its first complete tool call (streamed). */
  "firstToolCall",
  /** The first action passed validation and is about to run. */
  "firstActionValidated",
  "firstActionStarted",
  "firstActionFinished",
  /** The run reached a terminal status or parked for approval. */
  "stopped",
] as const;
export type LatencyStage = (typeof LATENCY_STAGES)[number];

/** fast: the regex fast path · jev-actions: jev chose the actions · jev / openai: the model tool loop. */
export type RouteKind = "fast" | "jev-actions" | "jev" | "openai";

export class RunLatency {
  private readonly stages: Partial<Record<LatencyStage, number>> = {};
  /** Model round trips this pass, in milliseconds each. */
  private readonly modelMs: number[] = [];
  /** Action durations this pass, in milliseconds each. */
  private readonly actionMs: number[] = [];
  route: RouteKind | null = null;
  /** The run was already under way (e.g. resumed after an approval): offsets include the wait. */
  resumed = false;

  constructor(
    private readonly createdAt: number,
    private readonly now: () => number = Date.now,
  ) {}

  mark(stage: LatencyStage): void {
    this.stages[stage] ??= Math.max(0, this.now() - this.createdAt);
  }

  /** Times one model request; marks the first one. */
  async model<T>(work: () => Promise<T>): Promise<T> {
    this.mark("firstModelRequest");
    const started = this.now();
    try {
      return await work();
    } finally {
      this.modelMs.push(this.now() - started);
    }
  }

  /** Times one action; marks the first start and finish. */
  async action<T>(work: () => Promise<T>): Promise<T> {
    this.mark("firstActionStarted");
    const started = this.now();
    try {
      return await work();
    } finally {
      this.actionMs.push(this.now() - started);
      this.mark("firstActionFinished");
    }
  }

  get recorded(): boolean {
    return Object.keys(this.stages).length > 1;
  }

  /** The event payload: stage offsets, per-request and per-action durations. No content, no names. */
  toPayload(): Record<string, unknown> {
    return {
      stages: { ...this.stages },
      route: this.route,
      resumed: this.resumed,
      modelMs: this.modelMs.slice(0, 50),
      actionMs: this.actionMs.slice(0, 50),
    };
  }
}
