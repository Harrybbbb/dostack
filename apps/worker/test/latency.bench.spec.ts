import { writeFileSync } from "node:fs";
import { type PrismaClient } from "@agentos/db";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { desktopCapability } from "../src/capabilities/desktop/desktop.capability";
import { generalCapability } from "../src/capabilities/general";
import { CapabilityRegistry } from "../src/capabilities/registry";
import { type CapabilityDefinition, defineTool, type Tool } from "../src/capabilities/types";
import { loadDotEnv } from "../src/config/load-env";
import { type PrismaService } from "../src/infrastructure/infrastructure.module";
import { actionModelName } from "../src/models/models.module";
import { FallbackChatModel, OpenAiChatModel, type ReasoningEffort } from "../src/models/openai-model";
import { SystemOneDecisionModel } from "../src/models/system-one";
import { RunEngine } from "../src/runs/run-engine";
import { RunStore } from "../src/runs/run-store";
import { createRun, resetDatabase, seedAgent, testPrisma } from "./support/database";

/**
 * Latency benchmark with the real models (OpenAI + jev, from .env) and the real desktop tool definitions,
 * but tools that only pretend (nothing on this Mac changes). Opt-in, because it spends model tokens:
 *
 *   AGENTOS_BENCH=1 pnpm --filter @agentos/worker exec vitest run test/latency.bench.spec.ts
 *
 * Uses the worker test database. Prints p50 / p95 per request in milliseconds since the run was created.
 */
const ACTION_MS = 30;

/** The desktop capability with every tool's effect kept and its execution replaced by a short no-op. */
function pretendDesktop(): CapabilityDefinition {
  return {
    ...desktopCapability,
    unavailableReason: async () => null,
    tools: desktopCapability.tools.map((tool) => {
      const real = tool as unknown as Tool<unknown>;
      return defineTool<unknown>({
        ...real,
        execute: async (args) => {
          await new Promise((r) => setTimeout(r, ACTION_MS));
          return `Done: ${real.describe(args).summary}.`;
        },
      });
    }),
  };
}

const SCENARIOS: { name: string; objective: string; repeat: number }[] = [
  {
    name: "fast: folder + VS Code + index.html",
    objective: "Create a folder called demo on my Desktop, open it in VS Code, and create an index.html file.",
    repeat: 10,
  },
  { name: "fast: open an app", objective: "Open Safari.", repeat: 10 },
  { name: "jev: play on YouTube", objective: "Play Galat Karam on YouTube.", repeat: 5 },
  { name: "jev: website", objective: "Pull up github.com for me.", repeat: 5 },
  {
    name: "jev: folder + open in Finder",
    objective: "Put a new folder called invoices in my documents and show it in Finder.",
    repeat: 5,
  },
  {
    name: "model: several desktop actions",
    objective: "Make a folder on my desktop for my portfolio site, open it in VS Code and add a starter index page.",
    repeat: 3,
  },
  { name: "model: one desktop action", objective: "Create a note with three dinner ideas for tonight.", repeat: 3 },
  { name: "answer: quick fact", objective: "What is the capital of Australia?", repeat: 5 },
  { name: "answer: quick translation", objective: "How do you say good morning in Spanish?", repeat: 5 },
];

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  return Math.round(sorted[low]! + (sorted[Math.ceil(rank)]! - sorted[low]!) * (rank - low));
}

describe.runIf(process.env.AGENTOS_BENCH === "1")("latency benchmark (real models)", () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    loadDotEnv();
    prisma = testPrisma();
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  it(
    "measures time to first action and to finish",
    async () => {
      const env = process.env;
      expect(env.OPENAI_API_KEY, "OPENAI_API_KEY is needed").toBeTruthy();
      await resetDatabase(prisma);
      const chat = new OpenAiChatModel(
        env.OPENAI_API_KEY!,
        env.OPENAI_MODEL ?? "gpt-5",
        env.OPENAI_BASE_URL || undefined,
        undefined,
        (env.OPENAI_REASONING_EFFORT as ReasoningEffort | undefined) ?? "low",
      );
      const action = actionModelName({
        OPENAI_ACTION_MODEL: env.OPENAI_ACTION_MODEL,
        OPENAI_MODEL: env.OPENAI_MODEL ?? "gpt-5",
        OPENAI_BASE_URL: env.OPENAI_BASE_URL || undefined,
      });
      const actionChat =
        action === (env.OPENAI_MODEL ?? "gpt-5")
          ? chat
          : new FallbackChatModel(
              new OpenAiChatModel(env.OPENAI_API_KEY!, action, env.OPENAI_BASE_URL || undefined, undefined, "minimal"),
              chat,
            );
      const decision = env.TYPESAFE_API_KEY
        ? new SystemOneDecisionModel(
            env.TYPESAFE_API_KEY,
            env.TYPESAFE_MODEL ?? "jev-latest",
            env.TYPESAFE_BASE_URL || "https://api.typesafe.ai",
          )
        : null;
      const store = new RunStore(prisma as PrismaService, { publish: async () => 1 });
      const engine = new RunEngine(
        prisma as PrismaService,
        store,
        new CapabilityRegistry([generalCapability, pretendDesktop()]),
        chat,
        decision,
        { runTimeoutMs: 180_000, maxSteps: 10, maxParallelTasks: 3, watchIntervalMs: 500 },
        pino({ level: "silent" }),
        { actionChat },
      );
      const seed = await seedAgent(prisma);

      const lines: string[] = [];
      const only = env.AGENTOS_BENCH_ONLY;
      for (const scenario of SCENARIOS.filter((s) => !only || s.name.includes(only))) {
        const first: number[] = [];
        const finished: number[] = [];
        const stageValues = new Map<string, number[]>();
        let planned = 0;
        const routes = new Set<string>();
        const modelMs: number[] = [];
        const actions: string[] = [];
        for (let i = 0; i < scenario.repeat; i++) {
          const run = await createRun(prisma, seed, scenario.objective);
          await engine.execute(run.id);
          const event = await prisma.runEvent.findFirst({ where: { runId: run.id, type: "run.latency" } });
          const payload = event?.payload as
            { route?: string; stages?: Record<string, number>; modelMs?: number[] } | undefined;
          modelMs.push(...(payload?.modelMs ?? []));
          const calls = await prisma.runEvent.findMany({
            where: { runId: run.id, type: "tool.call" },
            orderBy: { sequence: "asc" },
          });
          const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
          const errors = await prisma.runEvent.findMany({
            where: { runId: run.id, type: { in: ["run.error", "log"] } },
          });
          actions.push(
            `${done.status}: ${calls.map((c) => (c.payload as { tool: string }).tool).join(" → ") || "(no actions)"}` +
              (done.errorSummary ? ` · ${done.errorSummary}` : "") +
              errors.map((e) => ` · ${JSON.stringify(e.payload)}`).join(""),
          );
          if (payload?.route) routes.add(payload.route);
          if (payload?.stages?.firstActionStarted !== undefined) first.push(payload.stages.firstActionStarted);
          if (payload?.stages?.stopped !== undefined) finished.push(payload.stages.stopped);
          for (const [stage, value] of Object.entries(payload?.stages ?? {})) {
            stageValues.set(stage, [...(stageValues.get(stage) ?? []), value]);
          }
          planned += await prisma.task.count({ where: { runId: run.id } });
        }
        lines.push(
          `${scenario.name.padEnd(40)} route=${[...routes].join("/").padEnd(6)} n=${String(first.length).padStart(2)}` +
            `  first action p50=${percentile(first, 50)} p95=${percentile(first, 95)}` +
            `  finished p50=${percentile(finished, 50)} p95=${percentile(finished, 95)}`,
          `    stage p50: ${[...stageValues].map(([stage, values]) => `${stage}=${percentile(values, 50)}`).join(" ")}` +
            ` · steps per run ${(planned / scenario.repeat).toFixed(1)}`,
          `    model requests: ${modelMs.length} · each p50=${percentile(modelMs, 50)} p95=${percentile(modelMs, 95)}`,
          ...actions.map((a) => `    ${a}`),
        );
      }
      const report = `Latency with ${env.OPENAI_MODEL ?? "gpt-5"} (${env.OPENAI_REASONING_EFFORT ?? "low"}), desktop steps on ${action}; ms since the run was created; tools pretend, ${ACTION_MS} ms each\n${lines.join("\n")}\n`;
      process.stdout.write(`\n${report}\n`);
      if (env.AGENTOS_BENCH_OUT) writeFileSync(env.AGENTOS_BENCH_OUT, report);
    },
    15 * 60_000,
  );
});
