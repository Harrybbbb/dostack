import { describe, expect, it } from "vitest";
import { publicApprovalDetails, toPublicEvent } from "./public-events";

const row = (type: string, payload: Record<string, unknown>) => ({
  sequence: 3,
  type,
  taskId: null,
  payload,
  createdAt: new Date("2026-10-02T00:00:00Z"),
});

describe("toPublicEvent", () => {
  it("turns tool calls into plain actions and drops the tool name and arguments", () => {
    expect(
      toPublicEvent(row("tool.call", { tool: "open_url", args: { url: "https://x" }, summary: "Open youtube.com" }))
        ?.payload,
    ).toEqual({ text: "Open youtube.com" });
    expect(toPublicEvent(row("tool.result", { tool: "open_url", ok: false, preview: "Error: boom" }))).toMatchObject({
      type: "action.finished",
      payload: { text: "Work on the task", ok: false },
    });
  });

  it("drops internal-only events", () => {
    for (const type of [
      "run.routed",
      "review.result",
      "log",
      "claude_code.output",
      "memory.recalled",
      "plan.extended",
      "something.new",
    ]) {
      expect(toPublicEvent(row(type, { message: "x" }))).toBeNull();
    }
  });

  it("shows what a person said while the run went, without who-by or ids", () => {
    expect(
      toPublicEvent(row("user.message", { messageId: "m1", text: "Use Safari", source: "VOICE", by: "u1" }))?.payload,
    ).toEqual({ text: "Use Safari", source: "VOICE" });
    expect(toPublicEvent(row("user.message", { text: "x", source: "weird" }))?.payload).toEqual({
      text: "x",
      source: "TYPED",
    });
  });

  it("rebuilds payloads from an allowlist", () => {
    expect(toPublicEvent(row("run.created", { objective: "x", agentVersion: 2 }))?.payload).toEqual({});
    expect(
      toPublicEvent(
        row("plan.created", { tasks: [{ key: "a", title: "Draft", capability: "GENERAL", dependsOn: [] }] }),
      )?.payload,
    ).toEqual({ tasks: [{ key: "a", title: "Draft" }] });
    expect(
      toPublicEvent(
        row("approval.resolved", { approvalId: "a", action: "run_applescript", status: "APPROVED", by: "u" }),
      )?.payload,
    ).toEqual({ approvalId: "a", status: "APPROVED" });
  });

  it("shows approval details with friendly labels and hides scripts and other internals", () => {
    expect(
      publicApprovalDetails({
        script: "set volume output volume 50",
        session: "abc",
        title: "Lunch",
        body: "Soup",
        verdict: "REQUEST_CHANGES",
        folder: "",
      }),
    ).toEqual({ Title: "Lunch", Text: "Soup", Decision: "Request changes" });
  });

  it("shows every item a delete will move to the Trash", () => {
    expect(publicApprovalDetails({ items: "~/Desktop/old.txt\n~/Desktop/tmp" })).toEqual({
      Items: "~/Desktop/old.txt\n~/Desktop/tmp",
    });
  });
});
