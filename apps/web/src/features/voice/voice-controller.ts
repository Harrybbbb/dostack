import { PhraseBatcher } from "@agentos/contracts";
import { type VoiceApi, VoiceDispatcher, type VoiceOutcome, type VoiceTarget } from "./dispatcher";
import { VoiceSession, VoiceSessionError, type VoiceSessionEvents, type VoiceSessionState } from "./voice-session";

export type VoiceStatus = "idle" | VoiceSessionState;

export interface VoiceSnapshot {
  status: VoiceStatus;
  target: VoiceTarget | null;
  /** Words heard but not yet acted on. */
  caption: string;
  level: number;
  /** The last phrase acted on, shown briefly so people see what was understood. */
  heard: string | null;
  /** A new request still being spoken: it starts once the person pauses. */
  pending: string;
}

export interface VoiceHandlers {
  onOutcome(outcome: VoiceOutcome, target: VoiceTarget): void;
  onError(title: string, description: string): void;
}

/** Opens a listening session (the microphone, by default); tests pass a scripted one. */
export type StartVoiceSession = (events: VoiceSessionEvents, workspaceId?: string) => Promise<{ stop(): void }>;

const IDLE: VoiceSnapshot = { status: "idle", target: null, caption: "", level: 0, heard: null, pending: "" };
const HEARD_MS = 4_000;
const CHECK_MS = 150;

/**
 * The app's one voice session and what it is steering, outside React. The provider subscribes with
 * `useSyncExternalStore`; components call `start` / `stop`.
 */
export class VoiceController {
  private snapshot: VoiceSnapshot = IDLE;
  private readonly listeners = new Set<() => void>();
  private session: { stop(): void } | null = null;
  /** A session still starting (microphone permission, connection); stopping before it's up cancels it. */
  private starting: { session: { stop(): void } | null; cancelled: boolean } | null = null;
  private heardTimer: ReturnType<typeof setTimeout> | undefined;
  private handlers: VoiceHandlers | null = null;
  private readonly dispatcher: VoiceDispatcher;
  private batcher = new PhraseBatcher();
  private batchTimer: ReturnType<typeof setInterval> | undefined;
  /** For latency measurement: when listening started, and when the last phrase of a request was heard. */
  private listeningSince = 0;
  private lastPhraseAt = 0;

  constructor(
    api: VoiceApi,
    private readonly startSession: StartVoiceSession = (events, workspaceId) => VoiceSession.start(events, workspaceId),
  ) {
    this.dispatcher = new VoiceDispatcher(
      api,
      () => this.snapshot.target,
      (runId) => this.snapshot.target && this.set({ target: { ...this.snapshot.target, runId } }),
      Date.now,
      (agent) => this.snapshot.target && this.set({ target: { ...this.snapshot.target, agent } }),
    );
  }

  setHandlers(handlers: VoiceHandlers | null): void {
    this.handlers = handlers;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): VoiceSnapshot => this.snapshot;

  readonly getServerSnapshot = (): VoiceSnapshot => IDLE;

  /** Starts listening for `target`, ending any other session. Resolves false if it couldn't start. */
  async start(target: Omit<VoiceTarget, "runId"> & { runId?: string | null }): Promise<boolean> {
    this.session?.stop();
    this.session = null;
    if (this.starting) this.starting.cancelled = true;
    this.resetBatch();
    this.set({
      status: "connecting",
      target: { ...target, runId: target.runId ?? null },
      heard: null,
      caption: "",
      pending: "",
    });
    this.listeningSince = Date.now();
    // Events can fire before `start` resolves, so they check against this holder.
    const holder: { session: { stop(): void } | null; cancelled: boolean } = { session: null, cancelled: false };
    this.starting = holder;
    try {
      holder.session = await this.startSession(
        {
          onState: (state) => {
            if (holder.cancelled) return;
            if (state !== "closed") return this.set({ status: state });
            if (this.session === holder.session) {
              this.session = null;
              this.set({ status: "idle", level: 0, caption: "" });
              this.startBatch(); // stopping counts as finishing the sentence
            }
          },
          onCaption: (caption) => {
            if (holder.cancelled) return;
            this.batcher.activity(caption.trim() !== "", Date.now());
            this.set({ caption });
          },
          onLevel: (level) => !holder.cancelled && this.set({ level }),
          onPhrase: (phrase) => !holder.cancelled && void this.onPhrase(phrase),
          onError: (message) => this.handlers?.onError("Voice stopped", message),
        },
        target.workspaceId,
      );
      if (this.starting === holder) this.starting = null;
      if (holder.cancelled) {
        holder.session.stop(); // stopped while it was starting
        return false;
      }
      this.session = holder.session;
      return true;
    } catch (error) {
      if (this.starting === holder) this.starting = null;
      if (holder.cancelled) return false;
      this.set({ status: "idle", caption: "", level: 0 });
      this.handlers?.onError(
        "Couldn't start listening",
        error instanceof VoiceSessionError ? error.message : "Try again in a moment.",
      );
      return false;
    }
  }

  stop(): void {
    if (this.session) return this.session.stop();
    if (this.starting) {
      // Still asking for the microphone or connecting: give up on it now.
      this.starting.cancelled = true;
      this.starting = null;
      this.resetBatch();
      this.set({ status: "idle", caption: "", level: 0, pending: "" });
    }
  }

  dispose(): void {
    this.session?.stop();
    this.session = null;
    if (this.starting) this.starting.cancelled = true;
    this.starting = null;
    clearTimeout(this.heardTimer);
    this.resetBatch();
  }

  private async onPhrase(phrase: string): Promise<void> {
    try {
      const outcome = await this.dispatcher.handle(phrase);
      if (outcome.kind === "new") {
        this.lastPhraseAt = Date.now();
        this.batcher.push(outcome.text, this.lastPhraseAt);
        this.set({ pending: [this.snapshot.pending, outcome.text].filter(Boolean).join(" ") });
        if (!this.session) return this.startBatch();
        this.watchBatch();
        return;
      }
      this.report(outcome);
    } catch (error) {
      this.fail(error);
    }
  }

  /** Starts the batched request as soon as the person has paused long enough. */
  private watchBatch(): void {
    clearInterval(this.batchTimer);
    this.batchTimer = setInterval(() => {
      const text = this.batcher.due(Date.now());
      if (text) void this.launch(text);
    }, CHECK_MS);
  }

  private startBatch(): void {
    const text = this.batcher.flush();
    if (text) void this.launch(text);
  }

  private resetBatch(): void {
    clearInterval(this.batchTimer);
    this.batchTimer = undefined;
    this.batcher = new PhraseBatcher();
  }

  private async launch(text: string): Promise<void> {
    clearInterval(this.batchTimer);
    this.batchTimer = undefined;
    this.set({ pending: "" });
    try {
      this.report(await this.dispatcher.start(text, () => this.timing()));
    } catch (error) {
      this.fail(error);
    }
  }

  private timing(): { sinceListeningMs: number; sinceSpeechEndMs: number } | undefined {
    if (!this.listeningSince || !this.lastPhraseAt) return undefined;
    const now = Date.now();
    const clamp = (ms: number, max: number) => Math.min(max, Math.max(0, Math.round(ms)));
    return {
      sinceListeningMs: clamp(now - this.listeningSince, 86_400_000),
      sinceSpeechEndMs: clamp(now - this.lastPhraseAt, 600_000),
    };
  }

  private report(outcome: VoiceOutcome): void {
    const target = this.snapshot.target;
    if (outcome.kind === "started" || outcome.kind === "sent") this.showHeard(outcome.text);
    if (target) this.handlers?.onOutcome(outcome, target);
  }

  private fail(error: unknown): void {
    this.handlers?.onError("Couldn't do that", error instanceof Error ? error.message : "Try saying it again.");
  }

  private showHeard(text: string): void {
    this.set({ heard: text });
    clearTimeout(this.heardTimer);
    this.heardTimer = setTimeout(() => this.set({ heard: null }), HEARD_MS);
  }

  private set(patch: Partial<VoiceSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}
