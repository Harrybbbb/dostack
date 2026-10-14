import { type MicrophoneAccess, type RunEvent, type RunStatus } from "@agentos/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type VoiceSessionEvents } from "../voice-session";
import { NOTCH_TIMING, type NotchApi, NotchController } from "./notch-controller";

const AGENTS = [
  { id: "a1", name: "Desktop agent" },
  { id: "a2", name: "PR reviewer" },
];

function event(sequence: number, type: string, payload: Record<string, unknown> = {}): RunEvent {
  return { sequence, type, payload, createdAt: new Date().toISOString() } as unknown as RunEvent;
}

function setup(options: { microphone?: MicrophoneAccess; agents?: typeof AGENTS; workspace?: string | null } = {}) {
  let session: VoiceSessionEvents | null = null;
  const stop = vi.fn(() => session?.onState("closed"));
  let onRunEvent: ((event: RunEvent) => void) | null = null;
  const unfollow = vi.fn();
  let runStatus: RunStatus = "RUNNING";

  const api = {
    agents: vi.fn<NotchApi["agents"]>(async () => options.agents ?? AGENTS),
    runStatus: vi.fn<NotchApi["runStatus"]>(async () => ({ status: runStatus, agent: AGENTS[0]! })),
    sendMessage: vi.fn<NotchApi["sendMessage"]>(async () => undefined),
    startRun: vi.fn<NotchApi["startRun"]>(async () => ({ id: "run-1", agent: AGENTS[0]! })),
    cancelRun: vi.fn<NotchApi["cancelRun"]>(async () => undefined),
    pendingApproval: vi.fn<NotchApi["pendingApproval"]>(async () => null),
    decide: vi.fn<NotchApi["decide"]>(async () => undefined),
    run: vi.fn<NotchApi["run"]>(async () => ({
      status: runStatus,
      agent: AGENTS[0]!,
      summary: "Opened Notes.",
      errorSummary: null,
    })),
    latestAnswer: vi.fn<NotchApi["latestAnswer"]>(async () => null),
    pendingApprovals: vi.fn<NotchApi["pendingApprovals"]>(async () => []),
    pendingApprovalDetails: vi.fn<NotchApi["pendingApprovalDetails"]>(async () => ({
      id: "ap-1",
      summary: "Send the email to Ada",
      kind: "action" as const,
    })),
    follow: vi.fn<NotchApi["follow"]>((_w, _r, _after, listener) => {
      onRunEvent = listener;
      return unfollow;
    }),
  };
  const startSession = vi.fn(async (events: VoiceSessionEvents) => {
    session = events;
    return { stop };
  });
  const notch = new NotchController({
    api,
    workspace: async () => (options.workspace === undefined ? "w" : options.workspace),
    microphone: async () => options.microphone ?? "granted",
    startSession,
  });

  const disconnect = notch.connect();
  return {
    api,
    notch,
    disconnect,
    stop,
    startSession,
    unfollow,
    view: () => notch.getSnapshot(),
    voice: () => {
      if (!session) throw new Error("no session");
      return session;
    },
    runEvent: (e: RunEvent) => onRunEvent?.(e),
    setRunStatus: (status: RunStatus) => (runStatus = status),
    /** Lets promises settle and timers run, `ms` at a time. */
    advance: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      notch.tick();
    },
  };
}

/** Says a whole request and pauses, as the speech service reports it. */
async function say(t: ReturnType<typeof setup>, text: string) {
  t.voice().onCaption(text);
  t.voice().onCaption("");
  t.voice().onPhrase(text);
  await t.advance(1_500);
}

describe("NotchController", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("listens on the shortcut, starts one run with the whole request, and follows it to the end", async () => {
    const t = setup();
    await t.notch.toggle();
    expect(t.view()).toMatchObject({ visible: true, mic: "connecting", line: "Connecting…", status: "Connecting" });

    t.voice().onState("listening");
    expect(t.view()).toMatchObject({
      mic: "listening",
      status: "Listening",
      title: "Any agent",
      line: "Say an agent’s name and what to do.",
      muted: true,
    });

    t.voice().onCaption("open notes and");
    expect(t.view()).toMatchObject({ line: "open notes and", muted: false });

    await say(t, "open notes and write a shopping list");
    // No agent named: DoStack picks one (ADR 0016).
    expect(t.api.startRun).toHaveBeenCalledWith(
      "w",
      null,
      "open notes and write a shopping list",
      null,
      expect.anything(),
    );
    expect(t.api.follow).toHaveBeenCalledWith("w", "run-1", 0, expect.any(Function));
    expect(t.view()).toMatchObject({
      status: "Working",
      title: "Desktop agent",
      line: "“open notes and write a shopping list”",
      runId: "run-1",
    });

    t.runEvent(event(2, "action.started", { text: "Open Notes" }));
    expect(t.view()).toMatchObject({ line: "Open Notes", detail: "Working…" });

    t.setRunStatus("SUCCEEDED");
    t.runEvent(event(3, "run.status", { from: "RUNNING", to: "SUCCEEDED" }));
    await t.advance(0);
    expect(t.view()).toMatchObject({ status: "Done", line: "Opened Notes.", tone: "success", size: "expanded" });
    expect(t.unfollow).toHaveBeenCalled();

    // It keeps listening (one flow) and, once the result was read, shrinks to the slim strip.
    await t.advance(NOTCH_TIMING.resultMs + 500);
    expect(t.stop).not.toHaveBeenCalled();
    expect(t.view()).toMatchObject({ visible: true, size: "compact", mic: "listening", status: "Listening" });

    // The shortcut again: the microphone goes off, then the notch hides.
    await t.notch.toggle();
    expect(t.stop).toHaveBeenCalled();
    expect(t.view().mic).toBe("off");
    await t.advance(NOTCH_TIMING.hideAfterMs + 500);
    expect(t.view().visible).toBe(false);
  });

  it("keeps it all in one run: a pause or a finished run doesn't start another", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    await say(t, "Do one thing. Open notes for me.");
    expect(t.api.startRun).toHaveBeenCalledTimes(1);
    t.runEvent(event(2, "action.started", { text: "Open Notes" }));
    t.setRunStatus("SUCCEEDED");
    t.runEvent(event(3, "run.status", { to: "SUCCEEDED" }));
    await t.advance(0);
    expect(t.view().status).toBe("Done");

    // Seconds later, the rest of the thought: the same run picks up again (once they've paused).
    await t.advance(4_000);
    t.voice().onPhrase("And write an essay about cows.");
    await t.advance(1_500);
    expect(t.api.startRun).toHaveBeenCalledTimes(1);
    expect(t.api.sendMessage).toHaveBeenCalledWith("w", "run-1", "And write an essay about cows.", { continue: true });
    // Followed again from where it was, so its earlier ending isn't replayed.
    expect(t.api.follow).toHaveBeenLastCalledWith("w", "run-1", 3, expect.any(Function));
    expect(t.view()).toMatchObject({ status: "Working", line: "“And write an essay about cows.”", runId: "run-1" });

    // Fillers never reach the run.
    t.voice().onPhrase("Okay. Okay.");
    await t.advance(0);
    expect(t.api.sendMessage).toHaveBeenCalledTimes(1);

    t.setRunStatus("RUNNING");
    t.runEvent(event(5, "action.started", { text: "Write a note in Notes" }));
    expect(t.view().line).toBe("Write a note in Notes");
    t.api.latestAnswer.mockResolvedValue("I wrote a short essay about cows in Notes.");
    // The run's result recaps every step; the notch shows the answer to what was just said.
    t.api.run.mockResolvedValue({
      status: "SUCCEEDED",
      agent: AGENTS[0]!,
      summary: "Opened Notes, then wrote an essay about cows.",
      errorSummary: null,
    });
    t.runEvent(event(7, "run.status", { to: "SUCCEEDED" }));
    await t.advance(0);
    expect(t.view()).toMatchObject({ status: "Done", line: "I wrote a short essay about cows in Notes." });
  });

  it("listens until the shortcut is pressed again, reconnecting if the session drops", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    await t.advance(60_000);
    expect(t.stop).not.toHaveBeenCalled();
    expect(t.view()).toMatchObject({ visible: true, size: "compact", mic: "listening", status: "Listening" });

    // The speech service ends the session (its time limit): it listens again on its own.
    t.voice().onState("closed");
    await t.advance(NOTCH_TIMING.reconnectMs + 100);
    expect(t.startSession).toHaveBeenCalledTimes(2);
    t.voice().onState("listening");
    expect(t.view().mic).toBe("listening");

    await t.notch.toggle();
    expect(t.view()).toMatchObject({ mic: "off", line: "Didn’t hear anything." });
    await t.advance(NOTCH_TIMING.hideAfterMs + 500);
    expect(t.view().visible).toBe(false);
    expect(t.startSession).toHaveBeenCalledTimes(2);
  });

  it("names the agent when the person does", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    await say(t, "PR reviewer, review my latest pull request");
    expect(t.api.startRun).toHaveBeenCalledWith("w", "a2", "review my latest pull request", null, expect.anything());
  });

  it("pressing the shortcut again stops listening, and what was said still counts", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    t.voice().onPhrase("open youtube");
    await t.advance(0);
    await t.notch.toggle();
    expect(t.stop).toHaveBeenCalled();
    await t.advance(0);
    expect(t.api.startRun).toHaveBeenCalledWith("w", null, "open youtube", null, expect.anything());
  });

  it("asks for an approval and takes a click for it", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    await say(t, "email Ada the report");
    t.runEvent(event(2, "run.status", { from: "RUNNING", to: "WAITING_FOR_APPROVAL" }));
    await t.advance(0);
    expect(t.view()).toMatchObject({
      status: "Needs you",
      approval: { id: "ap-1", summary: "Send the email to Ada" },
      line: "Needs your approval: Send the email to Ada",
      detail: "Say “yes” or “no”",
      tone: "warning",
    });

    await t.notch.decide("approve");
    expect(t.api.decide).toHaveBeenCalledWith("w", "ap-1", "approve");
    expect(t.view()).toMatchObject({ approval: null, detail: "Approved", tone: "success" });
  });

  it("never offers a click for a resume request (that needs the app)", async () => {
    const t = setup();
    t.api.pendingApprovalDetails.mockResolvedValue({ id: "ap-2", summary: "Needs your resume", kind: "resume" });
    await t.notch.toggle();
    t.voice().onState("listening");
    await say(t, "apply to the Lever posting");
    t.runEvent(event(2, "approval.requested", { summary: "Needs your resume" }));
    await t.advance(0);
    expect(t.view()).toMatchObject({ approval: null, detail: "Open DoStack to add your resume.", tone: "warning" });
  });

  it("shrinks while a run works quietly and steps aside after a while", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    await say(t, "summarize my unread email");
    await t.notch.toggle(); // done talking
    await t.advance(NOTCH_TIMING.readMs + 500);
    expect(t.view()).toMatchObject({ visible: true, size: "compact", mic: "off", status: "Working" });

    t.notch.setHovering(true);
    expect(t.view().size).toBe("expanded");
    t.notch.setHovering(false);

    await t.advance(NOTCH_TIMING.quietRunHideMs);
    expect(t.view().visible).toBe(false);
  });

  it("catches the end of a run whose stream went quiet", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    await say(t, "open notes");
    t.setRunStatus("FAILED");
    t.api.run.mockResolvedValue({
      status: "FAILED",
      agent: AGENTS[0]!,
      summary: null,
      errorSummary: "Notes isn't installed.",
    });
    await t.advance(NOTCH_TIMING.pollMs + 500);
    await t.advance(0);
    expect(t.view()).toMatchObject({ status: "Couldn’t finish", line: "Notes isn't installed.", tone: "error" });
  });

  it("explains a blocked microphone and offers System Settings", async () => {
    const t = setup({ microphone: "denied" });
    await t.notch.toggle();
    expect(t.view()).toMatchObject({
      visible: true,
      mic: "off",
      line: "DoStack can’t use the microphone.",
      action: "microphone-settings",
      tone: "error",
    });
    expect(t.api.agents).not.toHaveBeenCalled();
  });

  it("asks people to sign in, and to create an agent first", async () => {
    const signedOut = setup({ workspace: null });
    await signedOut.notch.toggle();
    expect(signedOut.view()).toMatchObject({ action: "sign-in", line: "Sign in to DoStack to talk to your agents." });

    const empty = setup({ agents: [] });
    await empty.notch.toggle();
    expect(empty.view()).toMatchObject({ line: "Create an agent first, then talk to it.", mic: "off" });
  });

  it("dismisses at once and releases the microphone", async () => {
    const t = setup();
    await t.notch.toggle();
    t.voice().onState("listening");
    t.notch.dismiss();
    expect(t.stop).toHaveBeenCalled();
    expect(t.view().visible).toBe(false);
  });

  it("reconnects after being stopped, as React does with effects in development", async () => {
    const t = setup();
    t.disconnect();
    const again = t.notch.connect();
    await t.notch.toggle();
    t.voice().onState("listening");
    await say(t, "open notes");
    expect(t.view()).toMatchObject({ status: "Working", runId: "run-1" });
    again();
    expect(t.stop).toHaveBeenCalled();
    expect(t.unfollow).toHaveBeenCalled();
    expect(t.view().visible).toBe(false);
  });

  it("brings up an approval from any run, without the microphone, and takes a click", async () => {
    const t = setup();
    t.api.pendingApprovals.mockResolvedValue([
      {
        id: "ap-9",
        runId: "run-9",
        summary: "Move 3 items to the Trash: ~/Desktop/a, ~/Desktop/b, ~/Desktop/c",
        kind: "action",
        agentName: "Desktop agent",
        requestedAt: new Date().toISOString(),
      },
    ]);
    await t.advance(NOTCH_TIMING.approvalsMs + 100);
    await t.advance(0);
    expect(t.view()).toMatchObject({
      visible: true,
      size: "expanded",
      mic: "off",
      title: "Desktop agent",
      status: "Needs you",
      runId: "run-9",
      approval: { id: "ap-9" },
      tone: "warning",
    });
    expect(t.startSession).not.toHaveBeenCalled();
    expect(t.api.follow).toHaveBeenCalledWith("w", "run-9", 0, expect.any(Function));

    await t.notch.decide("approve");
    expect(t.api.decide).toHaveBeenCalledWith("w", "ap-9", "approve");

    // Shown once: it doesn't come back on the next check, even while still pending.
    t.api.follow.mockClear();
    t.notch.dismiss();
    await t.advance(NOTCH_TIMING.approvalsMs + 100);
    expect(t.api.follow).not.toHaveBeenCalled();
  });

  it("leaves old approvals in the app's inbox", async () => {
    const t = setup();
    t.api.pendingApprovals.mockResolvedValue([
      {
        id: "ap-old",
        runId: "run-old",
        summary: "Send the email",
        kind: "action",
        agentName: "Mail",
        requestedAt: new Date(Date.now() - NOTCH_TIMING.approvalFreshMs - 1_000).toISOString(),
      },
    ]);
    await t.advance(NOTCH_TIMING.approvalsMs + 100);
    expect(t.view().visible).toBe(false);
  });

  describe("the shortcut held or tapped", () => {
    it("holding is push-to-talk: listens while held, sends when let go", async () => {
      const t = setup();
      await t.notch.press();
      t.voice().onState("listening");
      expect(t.view()).toMatchObject({ mic: "listening", detail: "Let go when you’re done" });
      await t.advance(1_200);
      t.voice().onPhrase("what is the capital of France?");
      t.notch.release();
      expect(t.stop).toHaveBeenCalled(); // released: the microphone goes off, the request is sent
      await t.advance(0);
      expect(t.api.startRun).toHaveBeenCalledWith("w", null, "what is the capital of France?", null, expect.anything());
      expect(t.view().mic).toBe("off");
    });

    it("tapping keeps listening hands-free until the next press", async () => {
      const t = setup();
      t.notch.setShortcut("⌃⌥⌘D");
      await t.notch.press();
      t.voice().onState("listening");
      await t.advance(100);
      t.notch.release();
      expect(t.stop).not.toHaveBeenCalled();
      expect(t.view()).toMatchObject({ mic: "listening", detail: "⌃⌥⌘D to stop" });
      await t.advance(30_000);
      expect(t.stop).not.toHaveBeenCalled();
      await t.notch.press(); // ends hands-free listening (on release)
      t.notch.release();
      expect(t.stop).toHaveBeenCalled();
    });

    it("a hold let go before listening started never starts it", async () => {
      const t = setup();
      let allow!: (value: "granted") => void;
      const asking = new Promise<"granted">((resolve) => (allow = resolve));
      const slow = new NotchController({
        api: t.api,
        workspace: async () => "w",
        microphone: () => asking,
        startSession: t.startSession,
      });
      slow.connect();
      const pressing = slow.press();
      await t.advance(NOTCH_TIMING.holdMs + 50);
      slow.release();
      allow("granted");
      await pressing;
      expect(t.startSession).not.toHaveBeenCalled();
    });

    it("a second hold while the answer shows continues the same run", async () => {
      const t = setup();
      await t.notch.press();
      t.voice().onState("listening");
      t.voice().onPhrase("what is the capital of France?");
      await t.advance(1_000);
      t.notch.release();
      await t.advance(0);
      t.setRunStatus("SUCCEEDED");
      t.runEvent(event(3, "run.status", { to: "SUCCEEDED" }));
      await t.advance(2_000);
      expect(t.view()).toMatchObject({ visible: true, status: "Done" });

      await t.notch.press();
      t.voice().onState("listening");
      t.voice().onPhrase("and what about Japan?");
      await t.advance(1_000);
      t.notch.release();
      await t.advance(0);
      expect(t.api.startRun).toHaveBeenCalledTimes(1);
      expect(t.api.sendMessage).toHaveBeenCalledWith("w", "run-1", "and what about Japan?", { continue: true });
    });

    it("once the notch has folded away, the next request is a new run", async () => {
      const t = setup();
      await t.notch.press();
      t.voice().onState("listening");
      t.voice().onPhrase("what is the capital of France?");
      await t.advance(1_000);
      t.notch.release();
      await t.advance(0);
      t.setRunStatus("SUCCEEDED");
      t.runEvent(event(3, "run.status", { to: "SUCCEEDED" }));
      await t.advance(NOTCH_TIMING.hideAfterMs + 1_000);
      expect(t.view().visible).toBe(false);

      await t.notch.press();
      t.voice().onState("listening");
      t.voice().onPhrase("open notes");
      await t.advance(1_000);
      t.notch.release();
      await t.advance(0);
      expect(t.api.startRun).toHaveBeenCalledTimes(2);
    });
  });
});
