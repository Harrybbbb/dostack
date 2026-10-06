import { type PrismaClient } from "@agentos/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runnerAware } from "../src/capabilities/remote";
import { type CapabilityDefinition, defineTool, type Tool, type ToolContext } from "../src/capabilities/types";
import { loadDotEnv } from "../src/config/load-env";
import { createRun, resetDatabase, seedAgent, testPrisma } from "./support/database";

describe.runIf(process.env.AGENTOS_INTEGRATION === "1")("runner dispatch", () => {
  let prisma: PrismaClient;
  let localCalls = 0;

  const base: CapabilityDefinition & { id: "DESKTOP" } = {
    id: "DESKTOP",
    instructions: "",
    unavailableReason: async () => null,
    tools: [
      defineTool({
        name: "create_note",
        description: "",
        schema: z.object({ title: z.string() }),
        effect: "outward",
        describe: () => ({ summary: "", details: {} }),
        execute: async () => {
          localCalls += 1;
          return "created locally";
        },
      }),
    ],
  };

  beforeAll(() => {
    loadDotEnv();
    prisma = testPrisma();
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    localCalls = 0;
  });

  async function context(signal = new AbortController().signal): Promise<ToolContext> {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    return {
      runId: run.id,
      taskId: null as unknown as string,
      workspaceId: seed.workspace.id,
      signal,
      emit: async () => undefined,
      recordUsage: async () => undefined,
    };
  }

  const tool = (capability: CapabilityDefinition) => capability.tools[0] as unknown as Tool<Record<string, unknown>>;

  async function onlineRunner(workspaceId: string, capabilities = ["DESKTOP"]) {
    return prisma.runner.create({
      data: { workspaceId, name: "Mac", tokenHash: `h-${Math.random()}`, capabilities, lastSeenAt: new Date() },
    });
  }

  /** Plays the runner: claims the next action and completes it. */
  async function actAsRunner(runnerId: string, result: { ok: boolean; output?: string; error?: string }) {
    for (let i = 0; i < 100; i++) {
      const action = await prisma.runnerAction.findFirst({ where: { status: "PENDING" } });
      if (action) {
        await prisma.runnerAction.update({
          where: { id: action.id },
          data: { status: "CLAIMED", runnerId, claimedAt: new Date() },
        });
        await prisma.runnerAction.update({
          where: { id: action.id },
          data: {
            status: result.ok ? "SUCCEEDED" : "FAILED",
            output: result.output,
            error: result.error,
            finishedAt: new Date(),
          },
        });
        return action;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("no action appeared");
  }

  it("sends the call to an online runner instead of running it in the worker", async () => {
    const ctx = await context();
    const runner = await onlineRunner(ctx.workspaceId);
    const capability = runnerAware(base, { prisma, allowLocal: true, actionTimeoutMs: 5_000, pollMs: 20 });
    const [output, action] = await Promise.all([
      tool(capability).execute({ title: "Lunch" }, ctx),
      actAsRunner(runner.id, { ok: true, output: "created on the Mac" }),
    ]);
    expect(output).toBe("created on the Mac");
    expect(action).toMatchObject({ tool: "create_note", capability: "DESKTOP", args: { title: "Lunch" } });
    expect(localCalls).toBe(0);
  });

  it("surfaces runner failures as tool errors", async () => {
    const ctx = await context();
    const runner = await onlineRunner(ctx.workspaceId);
    const capability = runnerAware(base, { prisma, allowLocal: true, actionTimeoutMs: 5_000, pollMs: 20 });
    const [result] = await Promise.allSettled([
      tool(capability).execute({ title: "Lunch" }, ctx),
      actAsRunner(runner.id, { ok: false, error: "macOS blocked the action." }),
    ]);
    expect(result.status === "rejected" && String(result.reason)).toContain("macOS blocked the action.");
  });

  it("falls back to the worker only when allowed", async () => {
    const ctx = await context();
    expect(
      await tool(runnerAware(base, { prisma, allowLocal: true, actionTimeoutMs: 1_000 })).execute({ title: "x" }, ctx),
    ).toBe("created locally");
    const remoteOnly = runnerAware(base, { prisma, allowLocal: false, actionTimeoutMs: 1_000 });
    await expect(tool(remoteOnly).execute({ title: "x" }, ctx)).rejects.toThrow(/dostack runner start/);
    expect(await remoteOnly.unavailableReason({ workspaceId: ctx.workspaceId })).toMatch(/No runner is online/);
    await onlineRunner(ctx.workspaceId);
    expect(await remoteOnly.unavailableReason({ workspaceId: ctx.workspaceId })).toBeNull();
  });

  it("ignores offline runners and runners without the capability", async () => {
    const ctx = await context();
    await prisma.runner.create({
      data: {
        workspaceId: ctx.workspaceId,
        name: "Old",
        tokenHash: "stale",
        capabilities: ["DESKTOP"],
        lastSeenAt: new Date(Date.now() - 120_000),
      },
    });
    await onlineRunner(ctx.workspaceId, ["CLAUDE_CODE"]);
    const remoteOnly = runnerAware(base, { prisma, allowLocal: false, actionTimeoutMs: 1_000 });
    expect(await remoteOnly.unavailableReason({ workspaceId: ctx.workspaceId })).toMatch(/No runner is online/);
  });

  it("expires the action when no runner picks it up, or the run is stopped", async () => {
    const ctx = await context();
    await onlineRunner(ctx.workspaceId);
    const capability = runnerAware(base, {
      prisma,
      allowLocal: false,
      actionTimeoutMs: 1_000,
      claimTimeoutMs: 100,
      pollMs: 20,
    });
    await expect(tool(capability).execute({ title: "x" }, ctx)).rejects.toThrow(/No runner picked this action up/);
    expect((await prisma.runnerAction.findFirstOrThrow()).status).toBe("EXPIRED");

    const controller = new AbortController();
    const stopped = await context(controller.signal);
    await onlineRunner(stopped.workspaceId);
    const pending = tool(runnerAware(base, { prisma, allowLocal: false, actionTimeoutMs: 1_000, pollMs: 20 })).execute(
      { title: "x" },
      stopped,
    );
    setTimeout(() => controller.abort(), 100);
    await expect(pending).rejects.toThrow(/stopped/);
  });
});
