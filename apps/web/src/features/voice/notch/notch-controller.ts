import { type MicrophoneAccess, type RunEvent, type RunStatus, TERMINAL_RUN_STATUSES } from "@agentos/contracts";
import { describeEvent } from "@/features/runs/components/RunActivity";
import { ApiRequestError } from "@/lib/api/client";
import { type VoiceAgent, type VoiceApi, type VoiceOutcome, type VoiceTarget } from "../dispatcher";
import { type StartVoiceSession, VoiceController, type VoiceSnapshot } from "../voice-controller";

/**
 * The notch's timing (ADR 0017). Unlike the `dostack hotkey` launcher, the notch listens until the person
 * presses the shortcut again: everything said in between is one flow, steering (or continuing) one run.
 */
export const NOTCH_TIMING = {
  /** The notch hides this long after there's nothing left to show (a follow-up said by then continues). */
  hideAfterMs: 10_000,
  /** Holding the shortcut at least this long is push-to-talk; a shorter press is a tap (hands-free). */
  holdMs: 350,
  /** A long run with no news: the notch steps aside (the run carries on; it's in the app). */
  quietRunHideMs: 30_000,
  /** …but a question waiting for the person stays up longer. */
  approvalHideMs: 120_000,
  /** New text stays expanded this long before the notch shrinks to its slim strip. */
  readMs: 5_000,
  /** A finished run's result stays expanded longer, to be read. */
  resultMs: 12_000,
  /** The speech service ends sessions now and then (its time limit, a dropped connection): reconnect. */
  reconnectMs: 600,
  /** …but no more than this often in a minute, so a broken connection doesn't loop. */
  reconnectsPerMinute: 3,
  /** If the live stream goes quiet, check on the run this often. */
  pollMs: 5_000,
  /** While the notch isn't busy, look for approvals from any of the person's runs this often. */
  approvalsMs: 5_000,
  /** …asked for this recently (older ones wait in the app's Approvals inbox). */
  approvalFreshMs: 10 * 60_000,
  agentsFreshMs: 60_000,
} as const;

export type NotchTone = "normal" | "success" | "warning" | "error";
export type NotchMic = "off" | "connecting" | "listening" | "stopping";
export type NotchAction = "microphone-settings" | "sign-in" | null;

export interface NotchView {
  visible: boolean;
  /** `compact`: a slim strip while a run works on its own. `expanded`: something to read, say or answer. */
  size: "compact" | "expanded";
  mic: NotchMic;
  level: number;
  /** Who's listening: the agent's name, or "Any agent". */
  title: string;
  /** One or two words for the notch's right side: "Listening", "Working", "Done"… */
  status: string;
  line: string;
  /** The line is a prompt or placeholder, shown in the secondary color. */
  muted: boolean;
  detail: string;
  tone: NotchTone;
  /** The run being followed, for "Open". */
  runId: string | null;
  /** An approval the person can answer from the notch (resume requests need the app). */
  approval: { id: string; summary: string } | null;
  /** What the notch's button does when there's a problem the person can fix. */
  action: NotchAction;
}

export interface NotchApi extends VoiceApi {
  agents(workspaceId: string): Promise<VoiceAgent[]>;
  run(
    workspaceId: string,
    runId: string,
  ): Promise<{ status: RunStatus; agent: VoiceAgent; summary: string | null; errorSummary: string | null }>;
  /** What the run's newest step answered (the answer to the latest thing said), if it has one. */
  latestAnswer(workspaceId: string, runId: string): Promise<string | null>;
  /** Approvals waiting in the workspace, newest first. */
  pendingApprovals(
    workspaceId: string,
  ): Promise<
    { id: string; runId: string; summary: string; kind: "action" | "resume"; agentName: string; requestedAt: string }[]
  >;
  pendingApprovalDetails(
    workspaceId: string,
    runId: string,
  ): Promise<{ id: string; summary: string; kind: "action" | "resume" } | null>;
  /** Follows a run's public events live, after `afterSequence`; returns a function that stops following. */
  follow(workspaceId: string, runId: string, afterSequence: number, onEvent: (event: RunEvent) => void): () => void;
}

export interface NotchDependencies {
  api: NotchApi;
  /** The workspace to talk to, read on every press; null when the person isn't signed in. */
  workspace(): Promise<string | null>;
  /** Microphone permission; asks the system the first time. */
  microphone(): Promise<MicrophoneAccess>;
  startSession?: StartVoiceSession;
  now?: () => number;
}

interface FollowedRun {
  id: string;
  workspaceId: string;
  agentName: string;
  status: RunStatus | null;
  line: string;
  detail: string;
  tone: NotchTone;
  endedAt: number | null;
  approval: { id: string; summary: string } | null;
  stop: () => void;
  polledAt: number;
  /** The last event seen, so following it again after it's continued doesn't replay its ending. */
  sequence: number;
  finishing: boolean;
  /** Picked up again in this session: its newest step's answer is what the person is waiting for. */
  continued: boolean;
}

interface Notice {
  title?: string;
  line: string;
  detail: string;
  tone: NotchTone;
  action: NotchAction;
}

const HIDDEN: NotchView = {
  visible: false,
  size: "expanded",
  mic: "off",
  level: 0,
  title: "",
  status: "",
  line: "",
  muted: true,
  detail: "",
  tone: "normal",
  runId: null,
  approval: null,
  action: null,
};

const FINISHED = (status: RunStatus) => TERMINAL_RUN_STATUSES.includes(status);

export function oneLine(text: string, limit = 180): string {
  const flat = text.split(/\s+/).filter(Boolean).join(" ");
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

/**
 * What the voice notch in DoStack for Mac shows and does (ADR 0017), apart from drawing it. The shortcut
 * opens it and it listens until the shortcut is pressed again. Everything said in between is one flow: the
 * first request starts a run (handed to the agent it names, or one DoStack picks), and everything after
 * steers that run, or picks it up again once it finished, instead of starting new ones. It follows the run
 * live and takes "yes"/"no" (or a click) for approvals. The voice itself (phrases, batching, steering) is
 * the web app's `VoiceController`.
 */
export class NotchController {
  readonly voice: VoiceController;
  private readonly api: NotchApi;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private view: NotchView = HIDDEN;

  private visible = false;
  private hovering = false;
  private opening = false;
  /** Set when listening was stopped while it was still starting (a quick hold): it mustn't start after all. */
  private cancelled = false;
  /** The shortcut is down: when, and whether letting go ends hands-free listening that was already on. */
  private pressed: { at: number; endsHandsFree: boolean } | null = null;
  /** The person wants the microphone on (the notch is open), so a session that ends gets reconnected. */
  private listening = false;
  private session: { workspaceId: string; agents: VoiceAgent[] } | null = null;
  private reconnects: number[] = [];
  /** Approvals already shown (or handled), so one never pops up twice. */
  private readonly seenApprovals = new Set<string>();
  private approvalsCheckedAt = 0;
  private checkingApprovals = false;
  private notice: Notice | null = null;
  private run: FollowedRun | null = null;
  private agents: { workspaceId: string; list: VoiceAgent[]; at: number } | null = null;
  private shortcut: string | null = null;
  private openedAt = 0;
  private heardAt = 0;
  private heardAny = false;
  private closedAt = 0;
  private changedAt = 0;
  private lastVoice: VoiceSnapshot;

  constructor(private readonly deps: NotchDependencies) {
    this.api = deps.api;
    this.now = deps.now ?? Date.now;
    this.voice = new VoiceController(deps.api, deps.startSession);
    this.lastVoice = this.voice.getSnapshot();
  }

  /**
   * Starts reacting to the voice session; the returned function stops (and releases the microphone).
   * Safe to call again after stopping, as React does with effects in development.
   */
  connect(): () => void {
    this.voice.setHandlers({
      onOutcome: (outcome, target) => this.onOutcome(outcome, target),
      onError: (title, description) =>
        this.show({ title: "DoStack", line: description, detail: title, tone: "error", action: null }),
    });
    const unsubscribe = this.voice.subscribe(() => this.onVoice());
    return () => {
      this.listening = false;
      unsubscribe();
      this.voice.setHandlers(null);
      this.voice.dispose();
      this.forgetRun();
      this.visible = false;
      this.compose();
    };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): NotchView => this.view;

  readonly getServerSnapshot = (): NotchView => HIDDEN;

  setShortcut(label: string | null): void {
    this.shortcut = label;
    this.compose();
  }

  /**
   * Gets what a press needs (the workspace, its agents) ahead of time, so the first press after the app
   * starts is as quick as the rest. Quietly does nothing when signed out or offline.
   */
  async warm(): Promise<void> {
    try {
      const workspaceId = await this.deps.workspace();
      if (workspaceId) await this.agentsOf(workspaceId);
    } catch {
      // The press will try again.
    }
  }

  /** The pointer is over the notch: it stays open while the person reads or reaches for a button. */
  setHovering(hovering: boolean): void {
    if (this.hovering === hovering) return;
    this.hovering = hovering;
    this.compose();
  }

  /** "Talk to an Agent", or a shortcut that can't be held: start listening, or stop (what was said counts). */
  async toggle(): Promise<void> {
    if (this.listening || this.opening || this.voice.getSnapshot().status !== "idle") return this.stopListening();
    return this.startListening();
  }

  /**
   * The voice shortcut went down. Listening starts at once (no first words lost); what happens on release
   * depends on how long it was held: held, it's push-to-talk; tapped, the notch keeps listening hands-free
   * until the next press. A press while listening hands-free ends it.
   */
  async press(): Promise<void> {
    const handsFree = this.listening || this.voice.getSnapshot().status !== "idle";
    this.pressed = { at: this.now(), endsHandsFree: handsFree };
    this.compose();
    if (!handsFree) await this.startListening();
  }

  /** The voice shortcut came back up. */
  release(): void {
    const pressed = this.pressed;
    if (!pressed) return;
    this.pressed = null;
    if (pressed.endsHandsFree || this.now() - pressed.at >= NOTCH_TIMING.holdMs) this.stopListening();
    else this.compose(); // a tap: keep listening, hands-free
  }

  private stopListening(): void {
    this.listening = false;
    if (this.opening) this.cancelled = true;
    if (this.voice.getSnapshot().status !== "idle") this.voice.stop();
    this.compose();
  }

  private async startListening(): Promise<void> {
    if (this.opening) return;
    this.opening = true;
    this.cancelled = false;
    const now = this.now();
    const wasVisible = this.visible;
    this.visible = true;
    this.notice = null;
    this.openedAt = this.heardAt = this.changedAt = now;
    this.heardAny = false;
    try {
      const workspaceId = await this.deps.workspace();
      if (!workspaceId) {
        return this.show({
          line: "Sign in to DoStack to talk to your agents.",
          detail: "",
          tone: "normal",
          action: "sign-in",
        });
      }
      const microphone = await this.deps.microphone();
      if (microphone === "denied" || microphone === "restricted") {
        return this.show({
          line: "DoStack can’t use the microphone.",
          detail: "Allow it in System Settings › Privacy & Security › Microphone.",
          tone: "error",
          action: "microphone-settings",
        });
      }
      const agents = await this.agentsOf(workspaceId);
      if (agents.length === 0) {
        return this.show({ line: "Create an agent first, then talk to it.", detail: "", tone: "normal", action: null });
      }
      // Let go before it was ready (a very short hold): nothing to listen for after all.
      if (this.cancelled) return this.compose();
      // One flow: a run still going, or one the notch is still showing, takes what's said next ("and
      // Japan?" after the answer). Once the notch has folded away, a new request starts a new run.
      const run = this.run;
      const kept =
        run &&
        run.workspaceId === workspaceId &&
        (run.endedAt === null || (wasVisible && run.status !== "CANCELLED" && run.status !== "TIMED_OUT"))
          ? run
          : null;
      if (!kept) this.forgetRun();
      this.session = { workspaceId, agents };
      this.reconnects = [];
      this.listening = true;
      this.compose();
      const started = await this.voice.start({
        workspaceId,
        agent: agents.length === 1 ? agents[0]! : null,
        agents,
        runId: kept?.id ?? null,
        continuous: true,
      });
      if (!started) this.listening = false;
      else if (this.cancelled) this.stopListening();
    } catch (error) {
      this.show(
        error instanceof ApiRequestError && error.status === 401
          ? { line: "Sign in to DoStack to talk to your agents.", detail: "", tone: "normal", action: "sign-in" }
          : { line: "Couldn’t start listening.", detail: "Try again in a moment.", tone: "error", action: null },
      );
    } finally {
      this.opening = false;
    }
  }

  /** Answers the approval the run is waiting on, as a click (saying "yes"/"no" does the same). */
  async decide(decision: "approve" | "reject"): Promise<void> {
    const run = this.run;
    const approval = run?.approval;
    if (!run || !approval) return;
    run.approval = null;
    run.line = approval.summary;
    run.detail = decision === "approve" ? "Approved" : "Rejected";
    run.tone = decision === "approve" ? "success" : "normal";
    this.touch();
    try {
      await this.api.decide(run.workspaceId, approval.id, decision);
    } catch (error) {
      run.approval = approval;
      run.detail = error instanceof ApiRequestError ? error.message : "Couldn’t answer it. Try again.";
      run.tone = "error";
      this.touch();
    }
  }

  /** Hides at once (Esc, or the run was opened in the app). Listening stops too. */
  dismiss(): void {
    this.listening = false;
    if (this.voice.getSnapshot().status !== "idle") this.voice.stop();
    this.visible = false;
    this.compose();
  }

  /** Called about four times a second: stepping aside, and checking on a run whose stream went quiet. */
  tick(): void {
    const now = this.now();
    const voice = this.voice.getSnapshot();
    const run = this.run;
    if (run && run.endedAt === null && now - run.polledAt > NOTCH_TIMING.pollMs) {
      run.polledAt = now;
      void this.check(run);
    }
    if (now - this.approvalsCheckedAt > NOTCH_TIMING.approvalsMs) {
      this.approvalsCheckedAt = now;
      void this.checkApprovals();
    }
    if (this.visible && voice.status === "idle" && !this.hovering && !this.opening) {
      const idle = !run || run.endedAt !== null;
      const since = Math.max(this.closedAt, run?.endedAt ?? 0, this.changedAt);
      const quiet = run?.approval ? NOTCH_TIMING.approvalHideMs : NOTCH_TIMING.quietRunHideMs;
      if ((idle && now - since > NOTCH_TIMING.hideAfterMs) || (!idle && now - this.changedAt > quiet)) {
        this.visible = false;
      }
    }
    this.compose();
  }

  /**
   * An approval from any of the person's runs (one started in the window, say) comes up in the notch, with
   * Approve and Reject, when the notch isn't in the middle of something. The microphone stays off.
   */
  private async checkApprovals(): Promise<void> {
    const idle = () =>
      this.voice.getSnapshot().status === "idle" && !this.opening && (!this.run || this.run.endedAt !== null);
    if (this.checkingApprovals || !idle()) return;
    this.checkingApprovals = true;
    try {
      const workspaceId = await this.deps.workspace();
      if (!workspaceId) return;
      const now = this.now();
      const pending = await this.api.pendingApprovals(workspaceId);
      const fresh = pending.find(
        (approval) =>
          approval.kind === "action" &&
          !this.seenApprovals.has(approval.id) &&
          now - Date.parse(approval.requestedAt) < NOTCH_TIMING.approvalFreshMs,
      );
      for (const approval of pending) this.seenApprovals.add(approval.id);
      if (!fresh || !idle()) return;
      this.notice = null;
      this.visible = true;
      this.follow(workspaceId, fresh.runId, fresh.agentName, fresh.summary);
      const run = this.run!;
      Object.assign(run, {
        status: "WAITING_FOR_APPROVAL",
        approval: { id: fresh.id, summary: oneLine(fresh.summary) },
        line: `Needs your approval: ${oneLine(fresh.summary)}`,
        detail: "Approve or reject",
        tone: "warning",
      } satisfies Partial<FollowedRun>);
      this.touch();
    } catch {
      // Signed out, offline: the next check tries again.
    } finally {
      this.checkingApprovals = false;
    }
  }

  // ── voice ──

  private onVoice(): void {
    const voice = this.voice.getSnapshot();
    const now = this.now();
    if (voice.caption.trim() && voice.caption !== this.lastVoice.caption) {
      this.heardAt = now;
      this.heardAny = true;
      this.notice = null;
      this.changedAt = now;
    }
    if (voice.status === "idle" && this.lastVoice.status !== "idle") {
      this.closedAt = now;
      if (this.listening) this.reconnect();
    }
    if (voice.status !== this.lastVoice.status || voice.pending !== this.lastVoice.pending) this.changedAt = now;
    this.lastVoice = voice;
    this.compose();
  }

  /** The session ended without the person stopping it: listen again, in the same flow. */
  private reconnect(): void {
    const now = this.now();
    this.reconnects = this.reconnects.filter((at) => now - at < 60_000);
    const session = this.session;
    if (!session || this.reconnects.length >= NOTCH_TIMING.reconnectsPerMinute) {
      this.listening = false;
      return;
    }
    this.reconnects.push(now);
    const agent = this.lastVoice.target?.agent ?? null;
    setTimeout(() => {
      if (!this.listening || this.voice.getSnapshot().status !== "idle") return;
      void this.voice.start({ ...session, agent, runId: this.run?.id ?? null, continuous: true }).then((started) => {
        if (!started) this.listening = false;
      });
    }, NOTCH_TIMING.reconnectMs);
  }

  private onOutcome(outcome: VoiceOutcome, target: VoiceTarget): void {
    const now = this.now();
    this.heardAt = now;
    if (outcome.kind === "started") {
      this.follow(target.workspaceId, outcome.runId, target.agent?.name ?? "Any agent", outcome.text);
    } else if (outcome.kind === "sent" && outcome.continued) {
      this.resume(target.workspaceId, outcome.runId, target.agent?.name ?? "Any agent", outcome.text);
    } else if (outcome.kind === "sent" && this.run?.id === outcome.runId) {
      this.run.line = `“${oneLine(outcome.text)}”`;
      this.run.detail = `Sent to ${this.run.agentName}`;
      this.run.tone = "normal";
    } else if (outcome.kind === "stopped" && this.run) {
      this.run.line = "Stopping the run.";
      this.run.detail = "";
      this.run.tone = "normal";
    } else if (outcome.kind === "decided" && this.run) {
      this.run.approval = null;
      this.run.line = oneLine(outcome.summary);
      this.run.detail = outcome.decision === "approve" ? "Approved" : "Rejected";
      this.run.tone = outcome.decision === "approve" ? "success" : "normal";
    }
    this.touch();
  }

  // ── the run ──

  /** The session's finished run picked up again with what was just said: follow it from where it was. */
  private resume(workspaceId: string, runId: string, agentName: string, text: string): void {
    const run = this.run;
    if (!run || run.id !== runId) return this.follow(workspaceId, runId, agentName, text);
    run.stop();
    Object.assign(run, {
      status: "QUEUED",
      line: `“${oneLine(text)}”`,
      detail: "Continuing…",
      tone: "normal",
      endedAt: null,
      approval: null,
      polledAt: this.now(),
      finishing: false,
      continued: true,
    } satisfies Partial<FollowedRun>);
    run.stop = this.api.follow(workspaceId, runId, run.sequence, (event) => this.onRunEvent(run, event));
  }

  private follow(workspaceId: string, runId: string, agentName: string, objective: string): void {
    this.forgetRun();
    const run: FollowedRun = {
      id: runId,
      workspaceId,
      agentName,
      status: null,
      line: `“${oneLine(objective)}”`,
      detail: "Starting…",
      tone: "normal",
      endedAt: null,
      approval: null,
      stop: () => undefined,
      polledAt: this.now(),
      sequence: 0,
      finishing: false,
      continued: false,
    };
    this.run = run;
    run.stop = this.api.follow(workspaceId, runId, 0, (event) => this.onRunEvent(run, event));
  }

  private forgetRun(): void {
    this.run?.stop();
    this.run = null;
  }

  private onRunEvent(run: FollowedRun, event: RunEvent): void {
    if (this.run !== run || run.endedAt !== null) return;
    run.sequence = Math.max(run.sequence, event.sequence);
    const payload = event.payload;
    if (event.type === "run.agent" && typeof payload.name === "string") {
      run.agentName = payload.name;
    } else if (event.type === "run.status" && typeof payload.to === "string") {
      run.status = payload.to as RunStatus;
      if (FINISHED(run.status)) return void this.finish(run);
      if (run.status === "WAITING_FOR_APPROVAL") return void this.refreshApproval(run);
      if (run.approval) run.approval = null;
    } else if (event.type === "approval.requested") {
      return void this.refreshApproval(run);
    } else if (event.type === "approval.resolved") {
      run.approval = null;
    }
    if (event.type === "run.created" || event.type === "user.message" || event.type === "run.status")
      return this.touch();
    const text = describeEvent(event)?.text;
    if (text) {
      run.line = oneLine(text);
      run.detail = "Working…";
      run.tone = event.type === "action.finished" ? "error" : "normal";
    }
    this.touch();
  }

  private async refreshApproval(run: FollowedRun): Promise<void> {
    try {
      const pending = await this.api.pendingApprovalDetails(run.workspaceId, run.id);
      if (this.run !== run || run.endedAt !== null) return;
      run.status = "WAITING_FOR_APPROVAL";
      if (pending) this.seenApprovals.add(pending.id);
      run.approval = pending?.kind === "action" ? { id: pending.id, summary: oneLine(pending.summary) } : null;
      run.line = pending ? `Needs your approval: ${oneLine(pending.summary)}` : "Waiting for your approval";
      run.detail =
        pending?.kind === "resume"
          ? "Open DoStack to add your resume."
          : this.voice.getSnapshot().status === "listening"
            ? "Say “yes” or “no”"
            : "Approve or reject";
      run.tone = "warning";
      this.touch();
    } catch {
      // The next status event or check tries again.
    }
  }

  /** The stream can miss the end (a dropped connection): a quiet check every few seconds catches it. */
  private async check(run: FollowedRun): Promise<void> {
    try {
      const current = await this.api.run(run.workspaceId, run.id);
      if (this.run !== run || run.endedAt !== null) return;
      run.agentName = current.agent.name;
      if (FINISHED(current.status)) await this.finish(run, current);
    } catch {
      // A blip; the next check tries again.
    }
  }

  private async finish(run: FollowedRun, known?: Awaited<ReturnType<NotchApi["run"]>>): Promise<void> {
    if (run.endedAt !== null || run.finishing) return;
    run.finishing = true;
    let result = known;
    let answer: string | null = null;
    try {
      result ??= await this.api.run(run.workspaceId, run.id);
      // The result recaps every step; after a continuation, show the answer to what was just said.
      if (run.continued && result.status === "SUCCEEDED") {
        answer = await this.api.latestAnswer(run.workspaceId, run.id).catch(() => null);
      }
    } catch {
      result = undefined; // the next check tries again
    }
    run.finishing = false;
    // Only a run that is finished now ends: an ending replayed from before it was continued doesn't count.
    if (this.run !== run || run.endedAt !== null || !result || !FINISHED(result.status)) return;
    run.stop();
    run.approval = null;
    run.status = result.status;
    run.agentName = result.agent.name;
    if (run.status === "SUCCEEDED") {
      run.line = oneLine(answer || result.summary || "Done.");
      run.detail = "";
      run.tone = "success";
    } else if (run.status === "CANCELLED") {
      run.line = "Stopped.";
      run.detail = "";
      run.tone = "normal";
    } else {
      run.line = oneLine(result.errorSummary || "It didn’t finish.");
      run.detail = "";
      run.tone = "error";
    }
    run.endedAt = this.now();
    this.touch();
  }

  // ── view ──

  private async agentsOf(workspaceId: string): Promise<VoiceAgent[]> {
    const now = this.now();
    if (this.agents?.workspaceId === workspaceId && now - this.agents.at < NOTCH_TIMING.agentsFreshMs) {
      return this.agents.list;
    }
    const list = await this.api.agents(workspaceId);
    this.agents = { workspaceId, list, at: now };
    return list;
  }

  private show(notice: Notice): void {
    this.notice = notice;
    this.visible = true;
    this.closedAt = this.now();
    this.touch();
  }

  private touch(): void {
    this.changedAt = this.now();
    this.compose();
  }

  private compose(): void {
    if (!this.visible) {
      if (this.view.visible) this.emit({ ...this.view, visible: false });
      return;
    }
    const now = this.now();
    const voice = this.voice.getSnapshot();
    const run = this.run;
    const notice = this.notice;
    const mic: NotchMic = voice.status === "idle" || voice.status === "closed" ? "off" : voice.status;
    const title = notice?.title ?? run?.agentName ?? voice.target?.agent?.name ?? "Any agent";
    const speech = [voice.pending, voice.caption].filter(Boolean).join(" ");

    let line: string;
    let detail = "";
    let tone: NotchTone = "normal";
    let muted = false;
    if (notice && !speech) {
      ({ line, detail, tone } = notice);
    } else if (speech) {
      line = speech;
      const holding = this.pressed !== null && !this.pressed.endsHandsFree;
      detail =
        voice.pending && !voice.caption
          ? holding
            ? "Sends when you let go"
            : run
              ? "Sending when you pause…"
              : "Starting when you pause…"
          : "";
    } else if (run) {
      ({ line, detail, tone } = run);
      if (run.approval && detail === "Approve or reject" && mic === "listening") detail = "Say “yes” or “no”";
    } else if (mic === "connecting") {
      line = "Connecting…";
      muted = true;
    } else if (mic === "listening") {
      const agent = voice.target?.agent;
      line = agent ? `Tell ${agent.name} what to do.` : "Say an agent’s name and what to do.";
      detail =
        this.pressed && !this.pressed.endsHandsFree
          ? "Let go when you’re done"
          : this.shortcut
            ? `${this.shortcut} to stop`
            : "";
      muted = true;
    } else {
      line = this.heardAny ? "Didn’t catch a request." : "Didn’t hear anything.";
      muted = true;
    }

    const busy = run !== null && run.endedAt === null;
    const recentResult = run?.endedAt != null && now - run.endedAt < NOTCH_TIMING.resultMs;
    const status = notice && !speech ? "" : statusOf(mic, run, recentResult);
    // Expanded when there's something to read, say or answer; otherwise a slim strip (still listening).
    const expanded =
      speech !== "" ||
      notice !== null ||
      run?.approval != null ||
      this.hovering ||
      mic === "connecting" ||
      recentResult ||
      (mic === "off" && !busy) ||
      now - this.changedAt < NOTCH_TIMING.readMs;

    this.emit({
      visible: true,
      size: expanded ? "expanded" : "compact",
      mic,
      level: mic === "listening" ? voice.level : 0,
      title,
      status,
      line,
      muted,
      detail,
      tone,
      runId: run?.id ?? null,
      approval: run?.approval ?? null,
      action: notice && !speech ? notice.action : null,
    });
  }

  private emit(view: NotchView): void {
    if (shallowEqual(view, this.view)) return;
    this.view = view;
    for (const listener of this.listeners) listener();
  }
}

function statusOf(mic: NotchMic, run: FollowedRun | null, recentResult: boolean): string {
  if (mic === "connecting") return "Connecting";
  if (run && run.endedAt === null) {
    return run.approval || run.status === "WAITING_FOR_APPROVAL" ? "Needs you" : "Working";
  }
  const outcome = run
    ? run.status === "SUCCEEDED"
      ? "Done"
      : run.status === "CANCELLED"
        ? "Stopped"
        : "Couldn’t finish"
    : "";
  if (run && (recentResult || mic === "off")) return outcome;
  if (mic === "listening") return "Listening";
  return outcome;
}

function shallowEqual(a: NotchView, b: NotchView): boolean {
  return (Object.keys(a) as (keyof NotchView)[]).every((key) =>
    key === "approval"
      ? a.approval?.id === b.approval?.id && a.approval?.summary === b.approval?.summary
      : a[key] === b[key],
  );
}
