import { RUN_CONTROL_PREFIX, type RunControlSignal, runControlSignalSchema } from "@agentos/contracts";
import { type Redis } from "ioredis";

type Listener = (signal: RunControlSignal) => void;

/**
 * Control signals the API publishes for runs (a person interrupted, or cancelled). One pattern
 * subscription per worker; the engine listens per run while it executes. Signals only make the worker
 * react sooner: the database stays the source of truth, and the engine also polls it.
 */
export class RunSignals {
  private readonly listeners = new Map<string, Set<Listener>>();
  private started = false;

  constructor(private readonly subscriber: Pick<Redis, "psubscribe" | "on">) {}

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.subscriber.on("pmessage", (_pattern: string, channel: string, message: string) => {
      const signal = runControlSignalSchema.safeParse(message);
      if (!signal.success || !channel.startsWith(RUN_CONTROL_PREFIX)) return;
      for (const listener of this.listeners.get(channel.slice(RUN_CONTROL_PREFIX.length)) ?? []) {
        listener(signal.data);
      }
    });
    await this.subscriber.psubscribe(`${RUN_CONTROL_PREFIX}*`);
  }

  on(runId: string, listener: Listener): () => void {
    const set = this.listeners.get(runId) ?? new Set();
    set.add(listener);
    this.listeners.set(runId, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(runId);
    };
  }
}

/**
 * Lets an interrupt cut the current model turn (or tool) short. Each turn takes its own signal; an
 * interrupt aborts every turn in progress, and the executors then read the new message and carry on.
 * Unlike cancellation, the run keeps going.
 */
export class RunInbox {
  private readonly active = new Set<AbortController>();
  /** Message ids an interrupt was already raised for, so the poll doesn't abort the same turn twice. */
  private readonly raised = new Set<string>();

  turn(): { signal: AbortSignal; release(): void } {
    const controller = new AbortController();
    this.active.add(controller);
    return { signal: controller.signal, release: () => this.active.delete(controller) };
  }

  /** Aborts every turn in progress. With a message id, only the first call for that message counts. */
  interrupt(messageId?: string): void {
    if (messageId) {
      if (this.raised.has(messageId)) return;
      this.raised.add(messageId);
    }
    for (const controller of this.active) controller.abort();
    this.active.clear();
  }
}

/** Both signals in one (`AbortSignal.any`), tolerating a missing second signal. */
export function eitherSignal(base: AbortSignal, other: AbortSignal | undefined): AbortSignal {
  return other ? AbortSignal.any([base, other]) : base;
}
