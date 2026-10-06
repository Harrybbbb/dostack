import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { RunInbox, RunSignals } from "./interrupts";

describe("RunInbox", () => {
  it("aborts every turn in progress, but not turns that start afterwards", () => {
    const inbox = new RunInbox();
    const a = inbox.turn();
    const b = inbox.turn();
    b.release();
    inbox.interrupt();
    expect(a.signal.aborted).toBe(true);
    expect(b.signal.aborted).toBe(false); // already finished
    expect(inbox.turn().signal.aborted).toBe(false);
  });

  it("raises an interrupt only once per message", () => {
    const inbox = new RunInbox();
    const first = inbox.turn();
    inbox.interrupt("m1");
    expect(first.signal.aborted).toBe(true);
    const second = inbox.turn();
    inbox.interrupt("m1"); // the poll seeing the same undelivered message again
    expect(second.signal.aborted).toBe(false);
    inbox.interrupt("m2");
    expect(second.signal.aborted).toBe(true);
  });
});

describe("RunSignals", () => {
  it("routes valid signals to the run's listeners only", async () => {
    const redis = Object.assign(new EventEmitter(), { psubscribe: async () => 1 });
    const signals = new RunSignals(redis as never);
    await signals.start();
    const got: string[] = [];
    const off = signals.on("r1", (signal) => got.push(signal));
    signals.on("r2", () => got.push("wrong run"));
    redis.emit("pmessage", "*", "agentos:run-control:r1", "message");
    redis.emit("pmessage", "*", "agentos:run-control:r1", "bogus");
    redis.emit("pmessage", "*", "agentos:run-control:r1", "cancel");
    off();
    redis.emit("pmessage", "*", "agentos:run-control:r1", "message");
    expect(got).toEqual(["message", "cancel"]);
  });
});
