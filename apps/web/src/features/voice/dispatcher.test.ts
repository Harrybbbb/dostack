import { FOLLOW_UP_WINDOW_MS, type RunStatus } from "@agentos/contracts";
import { describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api/client";
import { type VoiceApi, VoiceDispatcher, type VoiceTarget } from "./dispatcher";

function setup(runId: string | null = null, status: RunStatus = "RUNNING") {
  const target: VoiceTarget = { workspaceId: "w", agent: { id: "a", name: "Desktop" }, runId };
  let next = 1;
  const api = {
    runStatus: vi.fn<VoiceApi["runStatus"]>(async () => ({ status, agent: { id: "a", name: "Desktop" } })),
    sendMessage: vi.fn<VoiceApi["sendMessage"]>(async () => undefined),
    startRun: vi.fn<VoiceApi["startRun"]>(async (_w, agentId) => ({
      id: `run-${next++}`,
      agent: { id: agentId ?? "a", name: "Agent" },
    })),
    cancelRun: vi.fn<VoiceApi["cancelRun"]>(async () => undefined),
    pendingApproval: vi.fn<VoiceApi["pendingApproval"]>(async () => null),
    decide: vi.fn<VoiceApi["decide"]>(async () => undefined),
  };
  const dispatcher = new VoiceDispatcher(
    api,
    () => target,
    (id) => (target.runId = id),
  );
  return { api, dispatcher, target };
}

describe("VoiceDispatcher", () => {
  it("treats phrases with no run going as a new request, then starts one run with the whole sentence", async () => {
    const { api, dispatcher, target } = setup();
    expect(await dispatcher.handle("create a folder on my desktop")).toEqual({
      kind: "new",
      text: "create a folder on my desktop",
    });
    expect(api.startRun).not.toHaveBeenCalled(); // no planning on a fragment
    const timing = { sinceListeningMs: 4_200, sinceSpeechEndMs: 710 };
    expect(await dispatcher.start("create a folder on my desktop and open it in VS Code", () => timing)).toEqual({
      kind: "started",
      runId: "run-1",
      text: "create a folder on my desktop and open it in VS Code",
    });
    // Timing (for latency reports) is measured when the request is sent.
    expect(api.startRun).toHaveBeenCalledWith(
      "w",
      "a",
      "create a folder on my desktop and open it in VS Code",
      null,
      timing,
    );
    expect(target.runId).toBe("run-1");
  });

  it("steers a run that is still going, at once", async () => {
    const { api, dispatcher } = setup("r1");
    expect(await dispatcher.handle("actually use Safari")).toEqual({
      kind: "sent",
      runId: "r1",
      text: "actually use Safari",
    });
    expect(api.sendMessage).toHaveBeenCalledWith("w", "r1", "actually use Safari");
  });

  it("continues a finished run, so answering its question works", async () => {
    const { api, dispatcher } = setup("old", "SUCCEEDED");
    expect(await dispatcher.handle("call it portfolio")).toEqual({ kind: "new", text: "call it portfolio" });
    expect(api.sendMessage).not.toHaveBeenCalled();
    await dispatcher.start("call it portfolio");
    expect(api.startRun).toHaveBeenCalledWith("w", "a", "call it portfolio", "old", undefined);
  });

  it("never continues another agent's run, or one from too long ago", async () => {
    let now = 0;
    const target: VoiceTarget = { workspaceId: "w", agent: { id: "a", name: "Desktop" }, runId: null };
    const api = {
      runStatus: vi.fn<VoiceApi["runStatus"]>(async () => ({ status: "SUCCEEDED", agent: { id: "a", name: "D" } })),
      sendMessage: vi.fn<VoiceApi["sendMessage"]>(async () => undefined),
      startRun: vi.fn<VoiceApi["startRun"]>(async (_w, agentId) => ({
        id: `run-${now}`,
        agent: { id: agentId ?? "a", name: "Agent" },
      })),
      cancelRun: vi.fn<VoiceApi["cancelRun"]>(async () => undefined),
      pendingApproval: vi.fn<VoiceApi["pendingApproval"]>(async () => null),
      decide: vi.fn<VoiceApi["decide"]>(async () => undefined),
    };
    const dispatcher = new VoiceDispatcher(
      api,
      () => target,
      (id) => (target.runId = id),
      () => now,
    );
    await dispatcher.start("write an implementation MD");
    target.agent = { id: "b", name: "PR Reviewer" }; // switched agents
    await dispatcher.start("review my open pull requests");
    expect(api.startRun).toHaveBeenLastCalledWith("w", "b", "review my open pull requests", null, undefined);
    now = FOLLOW_UP_WINDOW_MS + 1; // same agent, but much later
    await dispatcher.start("review the newest one too");
    expect(api.startRun).toHaveBeenLastCalledWith("w", "b", "review the newest one too", null, undefined);
  });

  it("starts a new request if the run finished between the check and the message", async () => {
    const { api, dispatcher } = setup("r1");
    api.sendMessage.mockRejectedValueOnce(new ApiRequestError("Finished.", 409, "RUN_FINISHED"));
    expect((await dispatcher.handle("now open notes")).kind).toBe("new");
  });

  it("decides a waiting approval with a bare yes or no", async () => {
    const { api, dispatcher } = setup("r1", "WAITING_FOR_APPROVAL");
    api.pendingApproval.mockResolvedValue({ id: "ap1", summary: "Run a Mac script" });
    expect(await dispatcher.handle("yes, go ahead")).toEqual({
      kind: "decided",
      decision: "approve",
      summary: "Run a Mac script",
    });
    expect(api.decide).toHaveBeenCalledWith("w", "ap1", "approve");
    await dispatcher.handle("no");
    expect(api.decide).toHaveBeenLastCalledWith("w", "ap1", "reject");
  });

  it("ignores a stray yes when there is nothing to decide or continue", async () => {
    const { dispatcher } = setup();
    expect(await dispatcher.handle("yes")).toEqual({ kind: "ignored" });
  });

  it("stops the run on a bare stop and starts fresh afterwards", async () => {
    const { api, dispatcher, target } = setup("r1");
    expect(await dispatcher.handle("stop")).toEqual({ kind: "stopped", runId: "r1" });
    expect(api.cancelRun).toHaveBeenCalledWith("w", "r1");
    expect(target.runId).toBeNull();
    await dispatcher.start("open safari");
    expect(api.startRun).toHaveBeenLastCalledWith("w", "a", "open safari", null, undefined);
  });

  it("ignores filler and keeps going after a failed phrase", async () => {
    const { api, dispatcher } = setup("r1");
    expect(await dispatcher.handle("um")).toEqual({ kind: "ignored" });
    api.sendMessage.mockRejectedValueOnce(new ApiRequestError("Nope", 500, "INTERNAL"));
    await expect(dispatcher.handle("open notes")).rejects.toThrow("Nope");
    expect((await dispatcher.handle("open notes")).kind).toBe("sent");
  });

  describe("talking to any agent (the voice shortcut)", () => {
    const agents = [
      { id: "d", name: "Desktop agent" },
      { id: "p", name: "PR reviewer" },
    ];
    function anyAgent() {
      const { api } = setup();
      const target: VoiceTarget = { workspaceId: "w", agent: null, runId: null, agents };
      const named = new VoiceDispatcher(
        api,
        () => target,
        (id) => (target.runId = id),
        Date.now,
        (agent) => (target.agent = agent),
      );
      return { api, dispatcher: named, target };
    }

    it("runs the agent the request names, without its name in the request", async () => {
      const { api, dispatcher, target } = anyAgent();
      expect(await dispatcher.start("Desktop agent, can you please open my notes")).toMatchObject({
        kind: "started",
        text: "can you please open my notes",
      });
      expect(api.startRun).toHaveBeenCalledWith("w", "d", "can you please open my notes", null, undefined);
      expect(target.agent).toEqual({ id: "d", name: "Agent" });
    });

    it("lets DoStack pick when no agent is named, then follows the agent it picked", async () => {
      const { api, dispatcher, target } = anyAgent();
      api.startRun.mockResolvedValueOnce({ id: "r9", agent: { id: "p", name: "PR reviewer" } });
      await dispatcher.start("review my open pull requests");
      expect(api.startRun).toHaveBeenCalledWith("w", null, "review my open pull requests", null, undefined);
      expect(target.agent).toEqual({ id: "p", name: "PR reviewer" });
    });

    it("remembers an agent named on its own for the next request", async () => {
      const { api, dispatcher, target } = anyAgent();
      expect(await dispatcher.start("PR reviewer")).toEqual({ kind: "addressed", agent: agents[1] });
      expect(api.startRun).not.toHaveBeenCalled();
      expect(target.agent).toEqual(agents[1]);
      await dispatcher.start("look at the newest pull request");
      expect(api.startRun).toHaveBeenCalledWith("w", "p", "look at the newest pull request", null, undefined);
    });

    it("starts a new request when another agent is named while a run is going", async () => {
      const { api, dispatcher, target } = anyAgent();
      target.agent = agents[0]!;
      target.runId = "r1";
      api.runStatus.mockResolvedValue({ status: "RUNNING", agent: agents[0]! });
      expect(await dispatcher.handle("PR reviewer, check my pull requests")).toEqual({
        kind: "new",
        text: "PR reviewer, check my pull requests",
      });
      expect(api.sendMessage).not.toHaveBeenCalled();
      expect((await dispatcher.handle("Desktop agent, use Safari instead")).kind).toBe("sent");
    });
  });
});

describe("VoiceDispatcher in one flow (the voice notch, ADR 0017)", () => {
  function flow(status: RunStatus) {
    const { api, dispatcher, target } = setup("r1", status);
    target.continuous = true;
    return { api, dispatcher, target };
  }

  it("collects what's said, then continues the session's finished run instead of starting a new one", async () => {
    for (const status of ["SUCCEEDED", "FAILED"] as const) {
      const { api, dispatcher } = flow(status);
      // Each phrase is held until the person pauses (no message per half-sentence)…
      expect(await dispatcher.handle("and write an essay")).toEqual({ kind: "new", text: "and write an essay" });
      expect(api.sendMessage).not.toHaveBeenCalled();
      // …then the whole thing goes to the run.
      expect(await dispatcher.start("and write an essay about cows")).toEqual({
        kind: "sent",
        runId: "r1",
        text: "and write an essay about cows",
        continued: true,
      });
      expect(api.sendMessage).toHaveBeenCalledWith("w", "r1", "and write an essay about cows", { continue: true });
      expect(api.startRun).not.toHaveBeenCalled();
    }
  });

  it("steers a run that is still going with one message, and continues one that just finished", async () => {
    const going = flow("RUNNING");
    expect(await going.dispatcher.start("actually use Safari")).toEqual({
      kind: "sent",
      runId: "r1",
      text: "actually use Safari",
    });
    expect(going.api.sendMessage).toHaveBeenCalledWith("w", "r1", "actually use Safari");

    const justDone = flow("RUNNING");
    justDone.api.sendMessage.mockRejectedValueOnce(new ApiRequestError("Finished.", 409, "RUN_FINISHED"));
    expect(await justDone.dispatcher.start("and Japan?")).toMatchObject({ kind: "sent", continued: true });
    expect(justDone.api.sendMessage).toHaveBeenLastCalledWith("w", "r1", "and Japan?", { continue: true });
  });

  it("starts fresh after a stop, and ignores fillers", async () => {
    const stopped = flow("CANCELLED");
    expect(await stopped.dispatcher.handle("open notes")).toEqual({ kind: "new", text: "open notes" });
    expect(await stopped.dispatcher.start("open notes")).toMatchObject({ kind: "started" });
    expect(stopped.api.sendMessage).not.toHaveBeenCalled();
    expect(stopped.api.startRun).toHaveBeenCalledTimes(1);

    const done = flow("SUCCEEDED");
    expect(await done.dispatcher.handle("Okay. Okay.")).toEqual({ kind: "ignored" });
    expect(done.api.sendMessage).not.toHaveBeenCalled();
  });
});
