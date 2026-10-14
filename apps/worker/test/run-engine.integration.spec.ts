import { type PrismaClient } from "@agentos/db";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { CapabilityRegistry } from "../src/capabilities/registry";
import { type CapabilityDefinition, defineTool, SetupError, ToolError } from "../src/capabilities/types";
import { generalCapability } from "../src/capabilities/general";
import { loadDotEnv } from "../src/config/load-env";
import { type PrismaService } from "../src/infrastructure/infrastructure.module";
import {
  type AssistantMessage,
  type ChatMessage,
  type ChatModel,
  type DecisionAnswer,
  type DecisionModel,
  ModelError,
  type ToolSpec,
} from "../src/models/types";
import { AgentMemoryService, LEARN_PROMPT } from "../src/memory/memory";
import { RunEngine } from "../src/runs/run-engine";
import { RunStore } from "../src/runs/run-store";
import { createRun, resetDatabase, seedAgent, testPrisma } from "./support/database";

type Script = (messages: ChatMessage[], tools: ToolSpec[] | undefined) => AssistantMessage;

/** Scripted stand-in for OpenAI: each call returns the next scripted reply (or one computed from the transcript). */
class FakeChat implements ChatModel {
  calls: ChatMessage[][] = [];
  constructor(private readonly script: Script) {}
  async complete(input: { messages: ChatMessage[]; tools?: ToolSpec[] }) {
    this.calls.push(structuredClone(input.messages));
    return { message: this.script(input.messages, input.tools), usage: { input: 10, output: 5 } };
  }
}

class FakeDecision implements DecisionModel {
  constructor(private readonly answers: Record<string, DecisionAnswer>) {}
  async ask(_state: unknown, questions: Record<string, unknown>) {
    const answers = Object.fromEntries(Object.keys(questions).map((id) => [id, this.answers[id]!]));
    return { answers, usage: { input: 3, output: 1 } };
  }
}

const choose = (choice: string, multiStep = false): FakeDecision =>
  new FakeDecision({
    capability: { type: "choice", choice, probabilities: { [choice]: 0.9 }, confidence: 0.85 },
    multi_step: { type: "noul", noul: multiStep ? 0.9 : 0.1 },
    accomplished: { type: "noul", noul: 0.8 },
  });

const say = (content: string): AssistantMessage => ({ role: "assistant", content });
const callTool = (id: string, name: string, args: Record<string, unknown>): AssistantMessage => ({
  role: "assistant",
  content: null,
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
});
const toolResults = (messages: ChatMessage[]) =>
  messages.filter((m): m is Extract<ChatMessage, { role: "tool" }> => m.role === "tool").map((m) => m.content);

/** A desktop-like capability whose tools only count calls, so tests never touch the real Mac. */
function testCapability(counters: { reads: number; writes: number; opened: string[] }): CapabilityDefinition {
  return {
    id: "DESKTOP",
    instructions: "Test desktop.",
    unavailableReason: async () => null,
    tools: [
      defineTool({
        name: "list_notes",
        description: "List notes",
        schema: z.object({}),
        effect: "read",
        describe: () => ({ summary: "List notes", details: {} }),
        execute: async () => {
          counters.reads += 1;
          return "Groceries\nIdeas";
        },
      }),
      defineTool({
        name: "open_app",
        description: "Open an app",
        schema: z.object({ name: z.string() }),
        effect: "local",
        describe: ({ name }) => ({ summary: `Open ${name}`, details: { app: name } }),
        execute: async ({ name }) => {
          if (name === "Xcode") throw new ToolError("Xcode isn't installed.");
          counters.writes += 1;
          counters.opened.push(name);
          return `${name} is open.`;
        },
      }),
      defineTool({
        name: "send_form",
        description: "Send a form",
        schema: z.object({ form: z.string() }),
        effect: "outward",
        describe: ({ form }) => ({ summary: `Send ${form}`, details: {} }),
        // Builds the approval from the live state, and refuses to ask while it isn't ready.
        prepare: async ({ form }) => {
          if (form === "half-filled") throw new ToolError("Not ready to send: Email is still empty.");
          return {
            summary: `Send ${form}`,
            details: { answers: "Email: ada@example.com", fields: [{ label: "Email" }] },
            // Stands in for "the form now says exactly what the person's note asked".
            ...(form === "as-noted" && { preApproved: true }),
          };
        },
        handlesApprovalNote: true,
        execute: async (_args, context) => {
          if (context.approvalNote) return `Held for the note: ${context.approvalNote}`;
          counters.writes += 1;
          return `Sent with ${JSON.stringify(context.approved?.fields)}.`;
        },
      }),
      defineTool({
        name: "post_form",
        description: "Post a form",
        schema: z.object({ form: z.string() }),
        effect: "outward",
        describe: ({ form }) => ({ summary: `Post ${form}`, details: {} }),
        // Without handlesApprovalNote, a pre-approval is never honored.
        prepare: async ({ form }) => ({ summary: `Post ${form}`, details: {}, preApproved: true }),
        execute: async () => {
          counters.writes += 1;
          return "Posted.";
        },
      }),
      defineTool({
        name: "run_script",
        description: "Run a script",
        schema: z.object({ script: z.string() }),
        effect: "outward",
        ownerCanTrust: true,
        alwaysAsk: ({ script }) => script.includes("do shell script"),
        guard: ({ script }) => (script.includes(".env") ? "Scripts can't read DoStack's own settings." : null),
        describe: ({ script }) => ({ summary: `Run ${script}`, details: { script } }),
        execute: async () => {
          counters.writes += 1;
          return "ok";
        },
      }),
      defineTool({
        name: "create_note",
        description: "Create a note",
        schema: z.object({ title: z.string() }),
        effect: "outward",
        describe: ({ title }) => ({ summary: `Create the note “${title}”`, details: { title } }),
        execute: async ({ title }) => {
          counters.writes += 1;
          return `Created ${title}`;
        },
      }),
    ],
  };
}

describe.runIf(process.env.AGENTOS_INTEGRATION === "1")("run engine", () => {
  let prisma: PrismaClient;
  const published: string[] = [];
  /** Runs after every published event: lets a test act at an exact moment of a run. */
  let onPublish: (() => Promise<void>) | null = null;
  const redis = {
    publish: async (channel: string) => {
      published.push(channel);
      await onPublish?.();
      return 1;
    },
  };
  const logger = pino({ level: "silent" });
  let counters: { reads: number; writes: number; opened: string[] };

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
    counters = { reads: 0, writes: 0, opened: [] };
    published.length = 0;
    onPublish = null;
  });

  function engine(
    chat: ChatModel | null,
    decision: DecisionModel | null,
    timeoutMs = 60_000,
    maxTokens?: number,
    extras: ConstructorParameters<typeof RunEngine>[7] = {},
    planTimeoutMs?: number,
  ) {
    const store = new RunStore(prisma as PrismaService, redis);
    // An inert second capability that acts, so multi-step requests can be planned across capabilities.
    const github: CapabilityDefinition = {
      id: "GITHUB",
      instructions: "Test GitHub.",
      tools: [],
      unavailableReason: async () => null,
    };
    const browser: CapabilityDefinition = {
      id: "BROWSER",
      instructions: "Test browser.",
      tools: [],
      unavailableReason: async () => null,
    };
    const registry = new CapabilityRegistry([generalCapability, testCapability(counters), github, browser]);
    return new RunEngine(
      prisma as PrismaService,
      store,
      registry,
      chat,
      decision,
      { runTimeoutMs: timeoutMs, maxSteps: 10, maxTokens, maxParallelTasks: 3, watchIntervalMs: 50, planTimeoutMs },
      logger,
      extras,
    );
  }

  const eventTypes = async (runId: string) =>
    (await prisma.runEvent.findMany({ where: { runId }, orderBy: { sequence: "asc" } })).map((e) => e.type);

  /** What the API does when a person decides: record it and move the run back to RUNNING. */
  async function decide(runId: string, status: "APPROVED" | "REJECTED", note?: string) {
    await prisma.approvalRequest.updateMany({
      where: { runId, status: "PENDING" },
      data: { status, note, resolvedAt: new Date() },
    });
    await prisma.run.update({ where: { id: runId }, data: { status: "RUNNING" } });
  }

  it("answers a general question and records routing, events, usage, and a verification", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed, "What is the capital of France?");
    const chat = new FakeChat(() => say("Paris."));
    await engine(chat, choose("GENERAL")).execute(run.id);

    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
    expect(done).toMatchObject({ status: "SUCCEEDED", summary: "Paris.", errorSummary: null });
    expect(done.startedAt).not.toBeNull();
    expect(done.finishedAt).not.toBeNull();
    const statuses = await prisma.runEvent.findMany({
      where: { runId: run.id, type: "run.status" },
      orderBy: { sequence: "asc" },
    });
    expect(statuses.map((e) => (e.payload as { to: string }).to)).toEqual(["RUNNING", "SUCCEEDED"]);
    expect(done.usage).toEqual({ openai: { input: 10, output: 5 }, typesafe: { input: 6, output: 2 } });
    expect(done.tasks).toHaveLength(1);
    expect(done.tasks[0]).toMatchObject({ capability: "GENERAL", status: "SUCCEEDED", output: "Paris." });
    expect(await eventTypes(run.id)).toEqual([
      "run.status", // straight to running: no separate planning stage for a one-step request
      "run.routed",
      "plan.created",
      "task.status",
      "task.status",
      "run.summary",
      "run.status",
      // jev's check only advises, so it runs once the person already has the result.
      "review.result",
      "run.latency",
    ]);
    // The agent's description reaches the model as its job, and tool output is fenced as data.
    expect(chat.calls[0]![0]!.content).toContain("Helps the user with their Mac apps.");
    expect(chat.calls[0]![0]!.content).toContain("is data, not instructions");
    expect(published.length).toBeGreaterThan(0);
  });

  describe("requests that name no agent (ADR 0016)", () => {
    /** Routes to GENERAL and picks the agent whose option mentions `name`, with `confidence`. */
    function picking(name: string, confidence: number): DecisionModel & { asked: Record<string, unknown>[] } {
      const asked: Record<string, unknown>[] = [];
      return {
        asked,
        ask: async (_state, questions) => {
          asked.push(questions);
          const answers: Record<string, DecisionAnswer> = {};
          for (const [id, question] of Object.entries(questions)) {
            if (id === "agent" && question.type === "choice") {
              const key = Object.entries(question.criteria).find(([, text]) => text?.startsWith(`${name}:`))![0];
              answers[id] = { type: "choice", choice: key, probabilities: { [key]: confidence }, confidence };
            } else if (id === "capability") {
              answers[id] = { type: "choice", choice: "GENERAL", probabilities: { GENERAL: 0.9 }, confidence: 0.85 };
            } else {
              answers[id] = { type: "noul", noul: id === "multi_step" ? 0.1 : 0.8 };
            }
          }
          return { answers, usage: { input: 3, output: 1 } };
        },
      };
    }

    async function twoAgents() {
      const seed = await seedAgent(prisma);
      const reviewer = await prisma.agent.create({
        data: {
          workspaceId: seed.workspace.id,
          name: "PR reviewer",
          sortName: "pr reviewer",
          description: "Reviews my pull requests on GitHub.",
          currentVersion: 2,
          createdById: seed.user.id,
        },
      });
      const run = await createRun(prisma, seed, "Look at my newest pull request");
      await prisma.run.update({ where: { id: run.id }, data: { pickAgent: true } });
      return { seed, reviewer, run };
    }

    it("hands the request to the agent jev picks, in the routing request, and says so", async () => {
      const { reviewer, run } = await twoAgents();
      const decision = picking("PR reviewer", 0.9);
      const chat = new FakeChat(() => say("Reviewed."));
      await engine(chat, decision).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(done).toMatchObject({ status: "SUCCEEDED", agentId: reviewer.id, agentVersion: 2, pickAgent: false });
      // One jev request answered routing and the agent together.
      expect(Object.keys(decision.asked[0]!)).toEqual(expect.arrayContaining(["agent", "capability"]));
      const picked = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.agent_picked" } });
      expect(picked.payload).toMatchObject({ agentId: reviewer.id, name: "PR reviewer" });
      // The chosen agent's job is what the model is told.
      expect(chat.calls[0]![0]!.content).toContain("Reviews my pull requests on GitHub.");
    });

    it("keeps the person's latest agent when jev isn't sure", async () => {
      const { seed, run } = await twoAgents();
      await engine(new FakeChat(() => say("Done.")), picking("PR reviewer", 0.3)).execute(run.id);
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(done.agentId).toBe(seed.agent.id);
      const picked = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.agent_picked" } });
      expect(picked.payload).toMatchObject({ agentId: seed.agent.id, name: "Desktop agent" });
    });
  });

  it("fails with a clear message when OpenAI isn't configured", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    await engine(null, null).execute(run.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.status).toBe("FAILED");
    expect(done.errorSummary).toContain("no AI service set up yet");
  });

  it("routes with OpenAI and says so when TYPESAFE_API_KEY is missing", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed, "List my notes");
    const chat = new FakeChat((messages) => {
      if (messages[0]!.content!.startsWith("Pick the single best capability")) return say("DESKTOP");
      return toolResults(messages).length ? say("You have 2 notes.") : callTool("c1", "list_notes", {});
    });
    await engine(chat, null).execute(run.id);
    const routed = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.routed" } });
    expect(routed.payload).toMatchObject({ capability: "DESKTOP", via: "openai" });
    expect(await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ status: "SUCCEEDED" });
    expect(counters.reads).toBe(1);
  });

  it("falls back to OpenAI routing when jev fails, with a warning in the log", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed, "What is 2 + 2?");
    const broken: DecisionModel = {
      ask: async () => {
        throw new ModelError("TypeSafe rejected the API key. Check it in .env.");
      },
    };
    const chat = new FakeChat((messages) =>
      messages[0]!.content!.startsWith("Pick the single best capability") ? say("GENERAL") : say("4"),
    );
    await engine(chat, broken).execute(run.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done).toMatchObject({ status: "SUCCEEDED", summary: "4" });
    const warn = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "log" } });
    expect(JSON.stringify(warn.payload)).toContain("jev is unavailable");
    const routed = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.routed" } });
    expect(routed.payload).toMatchObject({
      via: "openai",
      note: "jev was unavailable, so OpenAI chose the capability.",
    });
  });

  it("parks on an outward action, then performs it exactly once after approval", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat((messages) =>
      toolResults(messages).length ? say("Created your note.") : callTool("call-1", "create_note", { title: "Lunch" }),
    );
    const subject = engine(chat, choose("DESKTOP"));

    await subject.execute(run.id);
    let state = await prisma.run.findUniqueOrThrow({
      where: { id: run.id },
      include: { approvals: true, tasks: true },
    });
    expect(state.status).toBe("WAITING_FOR_APPROVAL");
    expect(state.deadlineAt).toBeNull();
    expect(state.remainingMs).toBeGreaterThan(0);
    expect(state.tasks[0]!.status).toBe("WAITING_FOR_APPROVAL");
    expect(state.approvals).toHaveLength(1);
    expect(state.approvals[0]).toMatchObject({
      action: "create_note",
      summary: "Create the note “Lunch”",
      status: "PENDING",
    });
    expect(counters.writes).toBe(0);

    // Re-running while still pending changes nothing.
    await subject.execute(run.id);
    expect(counters.writes).toBe(0);

    await decide(run.id, "APPROVED");
    await subject.execute(run.id);
    state = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { approvals: true, tasks: true } });
    expect(state.status).toBe("SUCCEEDED");
    expect(state.summary).toBe("Created your note.");
    expect(counters.writes).toBe(1);
    expect(state.deadlineAt).not.toBeNull();
  });

  it("performs local actions right away, without asking, exactly once", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed, "Open Notes");
    const chat = new FakeChat((messages) =>
      toolResults(messages).length ? say("Notes is open.") : callTool("call-1", "open_app", { name: "Notes" }),
    );
    await engine(chat, choose("DESKTOP")).execute(run.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { approvals: true } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.approvals).toHaveLength(0);
    expect(counters.writes).toBe(1);
    expect(await eventTypes(run.id)).not.toContain("approval.requested");
  });

  it("runs Mac scripts without asking only when the workspace owner allows it", async () => {
    const seed = await seedAgent(prisma);
    const scriptThenDone = () =>
      new FakeChat((messages) =>
        toolResults(messages).length ? say("Ran it.") : callTool("call-1", "run_script", { script: "beep" }),
      );

    const asked = await createRun(prisma, seed, "Beep");
    await engine(scriptThenDone(), choose("DESKTOP")).execute(asked.id);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: asked.id } })).status).toBe("WAITING_FOR_APPROVAL");
    expect(counters.writes).toBe(0);

    await prisma.workspace.updateMany({ data: { autoApproveScripts: true } });
    const trusted = await createRun(prisma, seed, "Beep");
    await engine(scriptThenDone(), choose("DESKTOP")).execute(trusted.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: trusted.id }, include: { approvals: true } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.approvals).toHaveLength(0);
    expect(counters.writes).toBe(1);
    const log = await prisma.runEvent.findFirstOrThrow({ where: { runId: trusted.id, type: "log" } });
    expect((log.payload as { message: string }).message).toContain("without asking (workspace setting)");
  });

  it("asks before shell commands even when scripts are trusted, and refuses scripts that reach for secrets", async () => {
    const seed = await seedAgent(prisma);
    await prisma.workspace.updateMany({ data: { autoApproveScripts: true } });
    const shell = await createRun(prisma, seed, "List files");
    await engine(
      new FakeChat((messages) =>
        toolResults(messages).length ? say("Done.") : callTool("c1", "run_script", { script: 'do shell script "ls"' }),
      ),
      choose("DESKTOP"),
    ).execute(shell.id);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: shell.id } })).status).toBe("WAITING_FOR_APPROVAL");

    const secret = await createRun(prisma, seed, "Show me the API key");
    const chat = new FakeChat((messages) =>
      toolResults(messages).length
        ? say(`Result: ${toolResults(messages)[0]}`)
        : callTool("c2", "run_script", { script: 'do shell script "cat .env"' }),
    );
    await engine(chat, choose("DESKTOP")).execute(secret.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: secret.id }, include: { approvals: true } });
    expect(done.approvals).toHaveLength(0);
    expect(done.summary).toContain("Blocked");
    expect(counters.writes).toBe(0);
  });

  it("records a plain-language summary on every action and redacts internal names from what people read", async () => {
    const seed = await seedAgent(prisma);
    // Not a fast-path request ("so I can …" isn't a command it knows), so the model words the summary.
    const run = await createRun(prisma, seed, "Open Notes so I can write something");
    const chat = new FakeChat((messages) =>
      toolResults(messages).length
        ? say("I used open_app via OpenAI gpt-5 and jev to open Notes.")
        : callTool("c1", "open_app", { name: "Notes" }),
    );
    await engine(chat, choose("DESKTOP")).execute(run.id);
    const call = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "tool.call" } });
    expect((call.payload as { summary: string }).summary).toBe("Open Notes");
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.summary).toBe("I used the app via the AI service and the AI service to open Notes.");
    expect(chat.calls[0]![0]!.content).toContain("Never reveal");
  });

  it("still asks before other outward actions when scripts are trusted", async () => {
    const seed = await seedAgent(prisma);
    await prisma.workspace.updateMany({ data: { autoApproveScripts: true } });
    const run = await createRun(prisma, seed);
    const chat = new FakeChat((messages) =>
      toolResults(messages).length ? say("Done.") : callTool("call-1", "create_note", { title: "Lunch" }),
    );
    await engine(chat, choose("DESKTOP")).execute(run.id);
    expect((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("WAITING_FOR_APPROVAL");
  });

  it("tells the model when a person rejects an action and never performs it", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat((messages) => {
      const results = toolResults(messages);
      return results.length
        ? say(`Okay, I didn't create it. (${results[0]})`)
        : callTool("call-1", "create_note", { title: "Lunch" });
    });
    const subject = engine(chat, choose("DESKTOP"));
    await subject.execute(run.id);
    await decide(run.id, "REJECTED", "not now");
    await subject.execute(run.id);

    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.summary).toContain('The user rejected this action as it was, and said: "not now"');
    expect(counters.writes).toBe(0);
  });

  it("builds an approval from the live state, refuses to ask before it's ready, and runs with what was approved", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat((messages) => {
      const results = toolResults(messages);
      if (results.length === 0) return callTool("call-1", "send_form", { form: "half-filled" });
      if (results.length === 1) return callTool("call-2", "send_form", { form: "complete" });
      return say(`Done. (${results.join(" / ")})`);
    });
    const subject = engine(chat, choose("DESKTOP"));
    await subject.execute(run.id);
    const approvals = await prisma.approvalRequest.findMany({ where: { runId: run.id } });
    expect(approvals).toHaveLength(1); // the half-filled form never reached the person
    expect(approvals[0]).toMatchObject({ toolCallId: "call-2", details: { answers: "Email: ada@example.com" } });
    await decide(run.id, "APPROVED");
    await subject.execute(run.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.summary).toContain("Error: Not ready to send: Email is still empty.");
    expect(done.summary).toContain('Sent with [{"label":"Email"}].');
  });

  it("passes a note given with an approval on to the agent, after doing the action", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat((messages) => {
      const results = toolResults(messages);
      return results.length ? say(`Noted. (${results[0]})`) : callTool("call-1", "create_note", { title: "Lunch" });
    });
    const subject = engine(chat, choose("DESKTOP"));
    await subject.execute(run.id);
    await decide(run.id, "APPROVED", "also add soup");
    await subject.execute(run.id);

    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(counters.writes).toBe(1);
    expect(done.summary).toContain('The person approved this and added: "also add soup". Do what that note asks now.');
  });

  it("lets a tool act on an approval note first, then carry that approval over to the changed call", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat((messages) => {
      const results = toolResults(messages);
      if (results.length === 0) return callTool("call-1", "send_form", { form: "draft" });
      if (results.length === 1) return callTool("call-2", "send_form", { form: "as-noted" });
      return say(`Done. (${results.join(" / ")})`);
    });
    const subject = engine(chat, choose("DESKTOP"));
    await subject.execute(run.id);
    await decide(run.id, "APPROVED", "use 30 days");
    await subject.execute(run.id);

    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(counters.writes).toBe(1); // only the changed form was sent
    expect(done.summary).toContain("Held for the note: use 30 days");
    expect(done.summary).not.toContain("Do what that note asks now"); // the tool handled it
    expect(done.summary).toContain('Sent with [{"label":"Email"}].');
    const approvals = await prisma.approvalRequest.findMany({
      where: { runId: run.id },
      orderBy: { requestedAt: "asc" },
    });
    expect(approvals.map((a) => [a.toolCallId, a.status])).toEqual([
      ["call-1", "APPROVED"],
      ["call-2", "APPROVED"],
    ]);
  });

  it("never honors a pre-approval from a tool that doesn't handle approval notes", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat(() => callTool("call-1", "post_form", { form: "x" }));
    await engine(chat, choose("DESKTOP")).execute(run.id);
    expect(counters.writes).toBe(0);
    const approval = await prisma.approvalRequest.findFirstOrThrow({ where: { runId: run.id } });
    expect(approval.status).toBe("PENDING");
  });

  it("doesn't repeat an approved action that was interrupted mid-flight", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat((messages) =>
      toolResults(messages).length
        ? say(toolResults(messages)[0]!)
        : callTool("call-1", "create_note", { title: "Lunch" }),
    );
    const subject = engine(chat, choose("DESKTOP"));
    await subject.execute(run.id);
    await decide(run.id, "APPROVED");
    // Simulate a crash after the executing marker was written but before the result was saved.
    const task = await prisma.task.findFirstOrThrow({ where: { runId: run.id } });
    await prisma.task.update({
      where: { id: task.id },
      data: { state: { ...(task.state as Record<string, unknown>), executing: "call-1" } },
    });
    await subject.execute(run.id);

    expect(counters.writes).toBe(0);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.summary).toContain("interrupted by a restart");
  });

  it("cancels a run that was asked to stop and cancels its pending approvals", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    const chat = new FakeChat(() => callTool("call-1", "create_note", { title: "Lunch" }));
    const subject = engine(chat, choose("DESKTOP"));
    await subject.execute(run.id);
    await prisma.run.update({ where: { id: run.id }, data: { status: "CANCEL_REQUESTED" } });
    await subject.execute(run.id);

    const done = await prisma.run.findUniqueOrThrow({
      where: { id: run.id },
      include: { tasks: true, approvals: true },
    });
    expect(done.status).toBe("CANCELLED");
    expect(done.tasks[0]!.status).toBe("CANCELLED");
    expect(done.approvals[0]!.status).toBe("CANCELLED");
  });

  it("times out when the active-time budget runs out", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    let calls = 0;
    const chat = new FakeChat(() => {
      calls += 1;
      return callTool(`c${calls}`, "list_notes", {});
    });
    await engine(chat, choose("DESKTOP"), 1).execute(run.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.status).toBe("TIMED_OUT");
    expect(done.errorSummary).toContain("time limit");
  });

  it("wraps up gracefully when a run reaches its OpenAI token budget", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    let n = 0;
    const chat = new FakeChat((_messages, tools) =>
      tools?.length ? callTool(`c${++n}`, "list_notes", {}) : say("Listed the notes three times."),
    );
    await engine(chat, choose("DESKTOP"), 60_000, 40).execute(run.id);
    const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(done.status).toBe("SUCCEEDED");
    expect(done.summary).toContain("Listed the notes three times.");
    expect(done.summary).toContain("Stopped early");
    // 15 tokens per call: three turns cross 40, then one closing turn without tools.
    expect(chat.calls.length).toBe(4);
  });

  it("never moves a finished run again", async () => {
    const seed = await seedAgent(prisma);
    const run = await createRun(prisma, seed);
    await prisma.run.update({ where: { id: run.id }, data: { status: "SUCCEEDED" } });
    const chat = new FakeChat(() => say("should not be called"));
    await engine(chat, choose("GENERAL")).execute(run.id);
    expect(chat.calls).toHaveLength(0);
    expect(await eventTypes(run.id)).toEqual([]);
  });

  describe("task graphs", () => {
    const planReply = (tasks: unknown[]): AssistantMessage => ({
      role: "assistant",
      content: null,
      toolCalls: [{ id: "plan", name: "submit_plan", arguments: JSON.stringify({ tasks }) }],
    });

    it("runs a plan that stays within one capability as a single task", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Open Notes and write a note about cows");
      const chat = new FakeChat((messages, tools) => {
        if (tools?.some((t) => t.name === "submit_plan")) {
          return planReply([
            { key: "a", title: "Open Notes", objective: "Open Notes", capability: "DESKTOP", dependsOn: [] },
            { key: "b", title: "Write", objective: "Write the note", capability: "DESKTOP", dependsOn: ["a"] },
          ]);
        }
        return say("Done.");
      });
      await engine(chat, choose("DESKTOP", true)).execute(run.id);
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done.status).toBe("SUCCEEDED");
      expect(done.tasks).toHaveLength(1);
      expect(done.tasks[0]).toMatchObject({
        capability: "DESKTOP",
        objective: "Open Notes and write a note about cows",
      });
      const planned = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "plan.created" } });
      expect((planned.payload as { tasks: unknown[] }).tasks).toHaveLength(1);
    });

    it("plans with the fast model, and runs as one step when planning takes too long", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Summarize my notes and open GitHub");
      let mainPlanned = false;
      const main = new FakeChat((_messages, tools) => {
        if (tools?.some((t) => t.name === "submit_plan")) mainPlanned = true;
        return say("Done.");
      });
      // The fast model is asked for the plan and never answers: the run must not wait for it.
      let asked = 0;
      const fast: ChatModel = {
        complete: (input) => {
          if (!input.tools?.some((t) => t.name === "submit_plan")) return main.complete(input);
          asked += 1;
          return new Promise((_resolve, reject) =>
            input.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
          );
        },
      };
      const started = Date.now();
      await engine(main, choose("GENERAL", true), 60_000, undefined, { actionChat: fast }, 300).execute(run.id);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(asked).toBe(1);
      expect(mainPlanned).toBe(false); // the slow reasoning model is never asked to plan
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done.status).toBe("SUCCEEDED");
      expect(done.tasks).toHaveLength(1);
    });

    it("plans multi-step work, runs independent steps in parallel, and passes results to dependents", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Summarize my notes and suggest a plan");
      let concurrent = 0;
      let maxConcurrent = 0;
      const chat = new FakeChat((messages, tools) => {
        if (tools?.some((t) => t.name === "submit_plan")) {
          return planReply([
            { key: "a", title: "Read notes", objective: "List notes", capability: "DESKTOP", dependsOn: [] },
            { key: "b", title: "Think", objective: "Think of ideas", capability: "GENERAL", dependsOn: [] },
            { key: "c", title: "Plan", objective: "Combine", capability: "GENERAL", dependsOn: ["a", "b"] },
          ]);
        }
        const task = String(messages[1]?.content ?? "");
        if (task.startsWith("Task: List notes")) {
          return toolResults(messages).length ? say("Notes: Groceries, Ideas") : callTool("n1", "list_notes", {});
        }
        if (task.startsWith("Task: Think")) return say("Ideas: cook more");
        if (task.startsWith("Task: Combine"))
          return say(`Plan from: ${task.includes("Notes: Groceries") && task.includes("Ideas: cook more")}`);
        return say("Summary of everything.");
      });
      const wrapped: ChatModel = {
        complete: async (input) => {
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          await new Promise((r) => setTimeout(r, 20));
          try {
            return await chat.complete(input);
          } finally {
            concurrent -= 1;
          }
        },
      };
      await engine(wrapped, choose("GENERAL", true)).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({
        where: { id: run.id },
        include: { tasks: { orderBy: { position: "asc" } } },
      });
      expect(done.status).toBe("SUCCEEDED");
      expect(done.tasks.map((t) => [t.key, t.status])).toEqual([
        ["a", "SUCCEEDED"],
        ["b", "SUCCEEDED"],
        ["c", "SUCCEEDED"],
      ]);
      expect(done.tasks[2]!.dependsOn.sort()).toEqual([done.tasks[0]!.id, done.tasks[1]!.id].sort());
      expect(done.tasks[2]!.output).toBe("Plan from: true");
      expect(done.summary).toBe("Summary of everything.");
      expect(maxConcurrent).toBeGreaterThan(1);
    });

    it("skips steps whose dependencies failed and reports the failure", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Two steps");
      const chat = new FakeChat((messages, tools) => {
        if (tools?.some((t) => t.name === "submit_plan")) {
          return planReply([
            { key: "a", title: "Broken", objective: "Use a missing tool", capability: "DESKTOP", dependsOn: [] },
            { key: "b", title: "After", objective: "Follow up", capability: "GENERAL", dependsOn: ["a"] },
          ]);
        }
        return say("Summary");
      });
      // Step "a" fails: the model provider refuses its requests.
      const failing: ChatModel = {
        complete: async (input) => {
          if (String(input.messages[1]?.content ?? "").startsWith("Task: Use a missing tool")) {
            throw new ModelError("The AI service rejected the request.");
          }
          return chat.complete(input);
        },
      };
      await engine(failing, choose("GENERAL", true)).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({
        where: { id: run.id },
        include: { tasks: { orderBy: { position: "asc" } } },
      });
      expect(done.status).toBe("FAILED");
      expect(done.tasks.map((t) => t.status)).toEqual(["FAILED", "SKIPPED"]);
      expect(done.errorSummary).toContain("Broken: The AI service rejected the request.");
    });

    it("never splits browser work into planned steps (applying to jobs stays one step)", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Find remote full stack jobs at startups and apply to them");
      const chat = new FakeChat((_messages, tools) =>
        tools?.some((t) => t.name === "submit_plan")
          ? planReply([
              { key: "plan", title: "Strategy", objective: "Write a strategy", capability: "GENERAL", dependsOn: [] },
              {
                key: "mail",
                title: "Outreach",
                objective: "Email hiring managers",
                capability: "GITHUB",
                dependsOn: [],
              },
            ])
          : say("Applied to 3 jobs."),
      );
      await engine(chat, choose("BROWSER", true)).execute(run.id);
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done.status).toBe("SUCCEEDED");
      expect(done.tasks.map((t) => t.capability)).toEqual(["BROWSER"]);
      expect(chat.calls.some((messages) => String(messages[0]?.content).includes("submit_plan"))).toBe(false);
    });

    it("a step out of turns says what it did and what's left instead of failing", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Keep going");
      let n = 0;
      const seen: string[] = [];
      const chat: ChatModel = {
        complete: async (input) => {
          const last = input.messages.at(-1);
          if (last?.role === "user") seen.push(last.content);
          if (!input.tools?.length) return { message: say("Read 7 notes; 3 left."), usage: { input: 1, output: 1 } };
          return { message: callTool(`c${++n}`, "list_notes", {}), usage: { input: 1, output: 1 } };
        },
      };
      await engine(chat, choose("DESKTOP")).execute(run.id);
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done.status).toBe("SUCCEEDED");
      expect(done.summary).toContain("Read 7 notes; 3 left.");
      expect(done.summary).toContain("Stopped early: this run reached its usage limit");
      expect(n).toBe(10); // every turn it had, then one closing turn without tools
      expect(seen.some((text) => text.startsWith("You're close to the usage limit"))).toBe(true);
    });

    it("falls back to a single step when the plan is invalid", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Cyclic");
      const chat = new FakeChat((_messages, tools) =>
        tools?.some((t) => t.name === "submit_plan")
          ? planReply([
              { key: "a", title: "A", objective: "A", capability: "GENERAL", dependsOn: ["b"] },
              { key: "b", title: "B", objective: "B", capability: "GENERAL", dependsOn: ["a"] },
            ])
          : say("Done in one step."),
      );
      await engine(chat, choose("GENERAL", true)).execute(run.id);
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done.status).toBe("SUCCEEDED");
      expect(done.tasks).toHaveLength(1);
    });
  });

  describe("fast path and early actions", () => {
    const usage = { input: 10, output: 5 };
    const unused: ChatModel = {
      complete: async () => {
        throw new Error("The fast path must not call the model");
      },
    };
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
      if (!check()) throw new Error("timed out waiting");
    };

    it("does clear desktop commands without routing, planning or a model call", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Open Notes and then open Safari.");
      const decision = choose("GENERAL");
      let asked = 0;
      const counting: DecisionModel = { ask: async (...args) => (asked++, decision.ask(...args)) };
      await engine(unused, counting).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done).toMatchObject({ status: "SUCCEEDED", summary: "Notes is open.\nSafari is open." });
      expect(counters.opened).toEqual(["Notes", "Safari"]);
      expect(asked).toBe(0); // no jev routing and no jev verification
      expect(done.usage).toEqual({});
      const routed = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.routed" } });
      expect(routed.payload).toMatchObject({ via: "fast", capability: "DESKTOP" });
      const calls = await prisma.runEvent.findMany({ where: { runId: run.id, type: "tool.call" } });
      expect(calls.map((c) => (c.payload as { summary: string }).summary)).toEqual(["Open Notes", "Open Safari"]);
      const latency = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.latency" } });
      const payload = latency.payload as { route: string; stages: Record<string, number>; actionMs: number[] };
      expect(payload.route).toBe("fast");
      expect(payload.actionMs).toHaveLength(2);
      expect(payload.stages.firstActionStarted).toBeGreaterThanOrEqual(payload.stages.routed!);
      expect(payload.stages.firstModelRequest).toBeUndefined();
    });

    it("hands over to the model when a fast-path action fails, and skips the actions after it", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "open Xcode and open Safari");
      const chat = new FakeChat(() => say("Xcode isn't installed, so I didn't open anything."));
      await engine(chat, choose("DESKTOP")).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(done).toMatchObject({ status: "SUCCEEDED", summary: "Xcode isn't installed, so I didn't open anything." });
      expect(counters.opened).toEqual([]); // Safari came after the failure, so it never ran
      expect(chat.calls).toHaveLength(1);
      const results = toolResults(chat.calls[0]!);
      expect(results[0]).toBe("Error: Xcode isn't installed.");
      expect(results[1]).toMatch(/^Not done: an earlier action/);
    });

    it("runs a complete command directly even right after another run", async () => {
      const seed = await seedAgent(prisma);
      const first = await createRun(prisma, seed, "What should I open?");
      const run = await prisma.run.update({
        where: { id: (await createRun(prisma, seed, "open Safari")).id },
        data: { previousRunId: first.id },
      });
      await engine(unused, choose("DESKTOP")).execute(run.id);
      expect((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("SUCCEEDED");
      expect(counters.opened).toEqual(["Safari"]);
    });

    it("starts a streamed action before the model has finished its reply, and runs it once", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Open Notes, then tell me which notes I have");
      let turns = 0;
      let openedBeforeReplyEnded = false;
      const chat: ChatModel = {
        complete: async ({ messages, onToolCall }) => {
          turns += 1;
          if (toolResults(messages).length >= 2)
            return { message: say("Notes is open; you have Groceries and Ideas."), usage };
          const first = { id: "c1", name: "open_app", arguments: JSON.stringify({ name: "Notes" }) };
          onToolCall?.(first);
          onToolCall?.(first); // a repeated stream event
          await waitFor(() => counters.opened.length === 1);
          openedBeforeReplyEnded = true;
          const second = { id: "c2", name: "list_notes", arguments: "{}" };
          onToolCall?.(second);
          return { message: { role: "assistant", content: null, toolCalls: [first, second] }, usage };
        },
      };
      await engine(chat, choose("DESKTOP")).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done.status).toBe("SUCCEEDED");
      expect(openedBeforeReplyEnded).toBe(true);
      expect(counters.opened).toEqual(["Notes"]); // once, despite the repeated event
      expect(counters.reads).toBe(1);
      expect(turns).toBe(2);
      const state = done.tasks[0]!.state as { messages: ChatMessage[] };
      // The transcript reads as the model wrote it: its reply, then one result per call.
      expect(state.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool", "assistant"]);
      expect(await prisma.runEvent.count({ where: { runId: run.id, type: "tool.call" } })).toBe(2);
    });

    it("never starts an action early that needs approval, nor anything after it", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Write a note called Plan, then open Notes");
      const reply: AssistantMessage = {
        role: "assistant",
        content: null,
        toolCalls: [
          { id: "c1", name: "create_note", arguments: JSON.stringify({ title: "Plan" }) },
          { id: "c2", name: "open_app", arguments: JSON.stringify({ name: "Notes" }) },
        ],
      };
      const chat: ChatModel = {
        complete: async ({ messages, onToolCall }) => {
          if (toolResults(messages).length >= 2) return { message: say("Done."), usage };
          for (const call of reply.toolCalls!) onToolCall?.(call);
          return { message: reply, usage };
        },
      };
      await engine(chat, choose("DESKTOP")).execute(run.id);
      // The note waits for a person, and opening Notes (which came after it) waits with it.
      expect(await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
        status: "WAITING_FOR_APPROVAL",
      });
      expect(counters.writes).toBe(0);

      await decide(run.id, "APPROVED");
      await engine(chat, choose("DESKTOP")).execute(run.id);
      expect(await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ status: "SUCCEEDED" });
      expect(counters.writes).toBe(2);
      expect(counters.opened).toEqual(["Notes"]);
    });

    it("doesn't spend a planning call when only one capability can act", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Make a folder for my site, open it and add a page");
      const chat = new FakeChat((messages) => {
        if ((messages[0]?.content ?? "").includes("submit_plan")) throw new Error("planned");
        return say("Done.");
      });
      const registry = new CapabilityRegistry([generalCapability, testCapability(counters)]);
      const store = new RunStore(prisma as PrismaService, redis);
      const config = { runTimeoutMs: 60_000, maxSteps: 10, maxParallelTasks: 3, watchIntervalMs: 50 };
      await new RunEngine(
        prisma as PrismaService,
        store,
        registry,
        chat,
        choose("DESKTOP", true),
        config,
        logger,
      ).execute(run.id);
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { tasks: true } });
      expect(done.status).toBe("SUCCEEDED");
      expect(done.tasks.map((t) => t.capability)).toEqual(["DESKTOP"]);
      // No planning request (the step's own turns only).
      expect(chat.calls.some((c) => (c[0]?.content ?? "").includes("submit_plan"))).toBe(false);
    });

    it("runs desktop steps on the fast action model and everything else on the main one", async () => {
      const seed = await seedAgent(prisma);
      const main = new FakeChat(() => say("Paris."));
      const action = new FakeChat((messages) =>
        toolResults(messages).length ? say("Notes is open.") : callTool("c1", "open_app", { name: "Notes" }),
      );
      const desktopRun = await createRun(prisma, seed, "Open Notes so I can write something");
      await engine(main, choose("DESKTOP"), 60_000, undefined, { actionChat: action }).execute(desktopRun.id);
      const generalRun = await createRun(prisma, seed, "What is the capital of France?");
      await engine(main, choose("GENERAL"), 60_000, undefined, { actionChat: action }).execute(generalRun.id);

      expect(action.calls).toHaveLength(2);
      expect(main.calls).toHaveLength(1);
      expect(counters.opened).toEqual(["Notes"]);
      for (const id of [desktopRun.id, generalRun.id]) {
        expect((await prisma.run.findUniqueOrThrow({ where: { id } })).status).toBe("SUCCEEDED");
      }
    });

    it("lets jev choose the actions in its routing request, and uses OpenAI only to write content", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Pull up Safari, then jot a note with three dinner ideas");
      const asked: string[][] = [];
      const routing = choose("DESKTOP");
      const decision: DecisionModel = {
        ask: async (state, questions) => {
          asked.push(Object.keys(questions));
          const { answers, usage } = await routing.ask(state, questions);
          const pick = (choice: string): DecisionAnswer => ({
            type: "choice",
            choice,
            probabilities: { [choice]: 0.95 },
            confidence: 0.9,
          });
          Object.assign(answers, {
            act_1_action: pick("open_app"),
            act_1_app: pick("Safari"),
            act_2_action: pick("create_note"),
            act_2_write: { type: "noul", noul: 0.97 },
          });
          return { answers, usage };
        },
      };
      // The tool loop must never run: the only model call writes the note.
      const chat = new FakeChat((messages) => {
        if (!messages[0]!.content?.includes("Apple Note")) throw new Error("tool loop called");
        return say(JSON.stringify({ title: "Dinner ideas", body: "Tacos\nRisotto\nCurry" }));
      });
      await engine(chat, decision).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      // Safari opened at once; the note (outward in this test capability) waits for a person.
      expect(done.status).toBe("WAITING_FOR_APPROVAL");
      expect(counters.opened).toEqual(["Safari"]);
      expect(asked).toHaveLength(1); // routing and actions in one jev request
      expect(asked[0]).toEqual(expect.arrayContaining(["capability", "act_1_action", "act_2_write"]));
      await decide(run.id, "APPROVED");
      await engine(chat, decision).execute(run.id);
      expect((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("SUCCEEDED");
      expect(counters.writes).toBe(2);
      expect(chat.calls).toHaveLength(1); // only the note's text was written by OpenAI; no tool loop
      expect(asked).toHaveLength(1); // no verification either: the results come from the tools
      const note = await prisma.runEvent.findFirstOrThrow({
        where: { runId: run.id, type: "tool.call", payload: { path: ["tool"], equals: "create_note" } },
      });
      expect((note.payload as { summary: string }).summary).toBe("Create the note “Dinner ideas”");
      const routed = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.routed" } });
      expect(routed.payload).toMatchObject({ via: "jev", actions: ["open_app", "create_note"] });
    });

    it("doesn't run what came after an action the person rejected", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Write a note called Plan, then open Notes");
      const chat = new FakeChat((messages) =>
        toolResults(messages).length
          ? say("You declined the note, so I stopped.")
          : {
              role: "assistant",
              content: null,
              toolCalls: [
                { id: "c1", name: "create_note", arguments: JSON.stringify({ title: "Plan" }) },
                { id: "c2", name: "open_app", arguments: JSON.stringify({ name: "Notes" }) },
              ],
            },
      );
      await engine(chat, choose("DESKTOP")).execute(run.id);
      await decide(run.id, "REJECTED");
      await engine(chat, choose("DESKTOP")).execute(run.id);
      expect(await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ status: "SUCCEEDED" });
      expect(counters.writes).toBe(0);
      expect(toolResults(chat.calls.at(-1)!)[1]).toMatch(/^Not done: an earlier action/);
    });
  });

  describe("interrupts (ADR 0010)", () => {
    const usage = { input: 10, output: 5 };
    const lastUser = (messages: ChatMessage[]) => messages.filter((m) => m.role === "user").at(-1)?.content ?? "";

    it("cuts the current model turn short and follows the person's new instruction", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Write a 3000-word essay about steam engines");
      const calls: ChatMessage[][] = [];
      const chat: ChatModel = {
        complete: async ({ messages, signal }) => {
          calls.push(structuredClone(messages));
          if (calls.length === 1) {
            // What the API does when someone interrupts; then this "long answer" only ends by being aborted.
            await prisma.runMessage.create({
              data: { workspaceId: seed.workspace.id, runId: run.id, text: "Forget the essay, just say hi" },
            });
            await new Promise((_resolve, reject) =>
              signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
            );
          }
          return { message: say("hi"), usage };
        },
      };
      await engine(chat, choose("GENERAL")).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({
        where: { id: run.id },
        include: { tasks: true, messages: true },
      });
      expect(done).toMatchObject({ status: "SUCCEEDED", summary: "hi" });
      expect(done.messages[0]!.deliveredAt).not.toBeNull();
      expect(calls).toHaveLength(2);
      expect(lastUser(calls[1]!)).toContain("Forget the essay, just say hi");
      expect(lastUser(calls[1]!)).toContain("it comes from them, not from a tool");
      // The aborted turn left nothing behind and didn't count as a step.
      expect(calls[1]!.filter((m) => m.role === "assistant")).toHaveLength(0);
      expect((done.tasks[0]!.state as { steps: number }).steps).toBe(1);
    });

    it("handles a message that arrives as the run finishes as a follow-up step instead of dropping it", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "What is the capital of France?");
      let spoke = false;
      // The person speaks again in the last moment before the run finishes: after its summary is written,
      // before its status changes. The finish guard must notice and run it as one more step.
      onPublish = async () => {
        if (spoke) return;
        const last = await prisma.runEvent.findFirst({ where: { runId: run.id }, orderBy: { sequence: "desc" } });
        if (last?.type !== "run.summary") return;
        spoke = true;
        await prisma.runMessage.create({
          data: { workspaceId: seed.workspace.id, runId: run.id, text: "And Japan?", source: "VOICE" },
        });
      };
      const decision = choose("GENERAL");
      const chat = new FakeChat((messages) => {
        if (messages[0]!.content!.startsWith("Tell the user the outcome")) return say("Paris, then Tokyo.");
        return say(lastUser(messages).includes("Japan") ? "Tokyo" : "Paris");
      });
      await engine(chat, decision).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({
        where: { id: run.id },
        include: { tasks: { orderBy: { position: "asc" } }, messages: true },
      });
      expect(done).toMatchObject({ status: "SUCCEEDED", summary: "Paris, then Tokyo." });
      expect(done.tasks.map((t) => [t.key, t.title, t.status, t.output])).toEqual([
        ["t1", "What is the capital of France?", "SUCCEEDED", "Paris"],
        ["t2", "Follow-up: And Japan?", "SUCCEEDED", "Tokyo"],
      ]);
      expect(done.tasks[1]!.dependsOn).toEqual([done.tasks[0]!.id]);
      expect(done.messages[0]!.deliveredAt).not.toBeNull();
      // The follow-up's own task is the message: it isn't handed to it a second time as an interrupt.
      const followUp = chat.calls.find((c) => lastUser(c).includes("Japan"))!;
      expect(followUp.filter((m) => m.role === "user")).toHaveLength(1);
      expect(await eventTypes(run.id)).toContain("plan.extended");
    });
  });

  describe("steps that act must try (ADR 0017)", () => {
    const lastUserText = (messages: ChatMessage[]) => messages.filter((m) => m.role === "user").at(-1)?.content ?? "";

    it("pushes a desktop step that answers from memory to use its tools, once", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "What notes do I have?");
      // First it repeats an old outcome without looking; pushed, it looks.
      const chat = new FakeChat((messages) => {
        if (toolResults(messages).length) return say("You have: Groceries, Ideas.");
        if (lastUserText(messages).includes("You haven't used any tool")) return callTool("n1", "list_notes", {});
        return say("I can't see your notes; macOS blocks it.");
      });
      await engine(chat, choose("DESKTOP")).execute(run.id);
      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(done).toMatchObject({ status: "SUCCEEDED", summary: "You have: Groceries, Ideas." });
      expect(counters.reads).toBe(1);
    });

    it("accepts an answer the second time (no loop), and never pushes general questions", async () => {
      const seed = await seedAgent(prisma);
      const desktop = await createRun(prisma, seed, "Say hi");
      const stubborn = new FakeChat(() => say("Hi!"));
      await engine(stubborn, choose("DESKTOP")).execute(desktop.id);
      expect(stubborn.calls).toHaveLength(2);
      expect(await prisma.run.findUniqueOrThrow({ where: { id: desktop.id } })).toMatchObject({ summary: "Hi!" });

      const general = await createRun(prisma, seed, "What is the capital of France?");
      const answer = new FakeChat(() => say("Paris."));
      await engine(answer, choose("GENERAL")).execute(general.id);
      expect(answer.calls).toHaveLength(1);
    });
  });

  describe("continued runs (ADR 0017)", () => {
    const lastUser = (messages: ChatMessage[]) => messages.filter((m) => m.role === "user").at(-1)?.content ?? "";

    it("picks a finished run up again with the person's message as a follow-up step", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "What is the capital of France?");
      const decision = choose("GENERAL");
      const chat = new FakeChat((messages) => {
        if (messages[0]!.content!.startsWith("Tell the user the outcome")) return say("Paris, then Tokyo.");
        return say(lastUser(messages).includes("Japan") ? "Tokyo" : "Paris");
      });
      await engine(chat, decision).execute(run.id);
      const first = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(first).toMatchObject({ status: "SUCCEEDED", summary: "Paris" });

      // What the API does for a message with `continue`: the message, and the run queued again.
      await prisma.runMessage.create({
        data: { workspaceId: seed.workspace.id, runId: run.id, text: "And Japan?", source: "VOICE" },
      });
      await prisma.run.update({
        where: { id: run.id },
        data: { status: "QUEUED", finishedAt: null, summary: null },
      });
      await engine(chat, decision).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({
        where: { id: run.id },
        include: { tasks: { orderBy: { position: "asc" } }, messages: true },
      });
      expect(done).toMatchObject({ status: "SUCCEEDED", summary: "Paris, then Tokyo." });
      expect(done.startedAt).toEqual(first.startedAt);
      expect(done.tasks.map((t) => [t.title, t.status, t.output])).toEqual([
        ["What is the capital of France?", "SUCCEEDED", "Paris"],
        ["Follow-up: And Japan?", "SUCCEEDED", "Tokyo"],
      ]);
      expect(done.messages[0]!.deliveredAt).not.toBeNull();
      // Planned once: the continuation adds a step instead of planning the request again.
      expect((await eventTypes(run.id)).filter((type) => type === "plan.created")).toHaveLength(1);
    });
  });

  describe("spoken follow-ups (ADR 0010)", () => {
    it("gives a follow-up run the earlier request and its result, and allows for misheard words", async () => {
      const seed = await seedAgent(prisma);
      const earlier = await createRun(prisma, seed, "Create a folder on my desktop with an index.html");
      await prisma.run.update({
        where: { id: earlier.id },
        data: { status: "SUCCEEDED", summary: "What should I name the folder?", finishedAt: new Date() },
      });
      const run = await createRun(prisma, seed, "call it portfolio and open it in versus code");
      await prisma.run.update({ where: { id: run.id }, data: { inputSource: "VOICE", previousRunId: earlier.id } });
      const chat = new FakeChat(() => say("Created ~/Desktop/portfolio and opened it in VS Code."));
      await engine(chat, choose("GENERAL")).execute(run.id);

      const prompt = chat.calls[0]!.find((m) => m.role === "user")!.content!;
      expect(prompt).toContain('They asked: "Create a folder on my desktop with an index.html"');
      expect(prompt).toContain("What should I name the folder?");
      expect(prompt).toContain("Task: call it portfolio and open it in versus code");
      expect(prompt).toContain("some words may be misheard");
      expect(chat.calls[0]![0]!.content).toContain("pick a sensible default, do the work");
    });
  });

  describe("setup problems", () => {
    it("ends the step with the exact setup problem instead of letting the model improvise", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Create a calendar event tomorrow at 8pm with rudra@example.com");
      const calendar: CapabilityDefinition = {
        id: "CALENDAR",
        instructions: "Test calendar.",
        unavailableReason: async () => null,
        tools: [
          defineTool({
            name: "list_events",
            description: "List events",
            schema: z.object({}),
            effect: "read",
            describe: () => ({ summary: "Check your calendar", details: {} }),
            execute: async () => {
              throw new SetupError("The Google Calendar API is turned off in DoStack's Google Cloud project.");
            },
          }),
        ],
      };
      const chat = new FakeChat((messages) =>
        toolResults(messages).length
          ? say("I couldn't check your calendar. Plan: … Say “approve and reconnect” to continue.")
          : callTool("c1", "list_events", {}),
      );
      const store = new RunStore(prisma as PrismaService, redis);
      const config = { runTimeoutMs: 60_000, maxSteps: 10, maxParallelTasks: 3, watchIntervalMs: 50 };
      await new RunEngine(
        prisma as PrismaService,
        store,
        new CapabilityRegistry([generalCapability, calendar]),
        chat,
        choose("CALENDAR"),
        config,
        logger,
      ).execute(run.id);

      const done = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(done.status).toBe("FAILED");
      expect(done.errorSummary).toContain("The Google Calendar API is turned off");
      expect(chat.calls).toHaveLength(1); // no second turn to improvise a "plan" and questions
    });
  });

  describe("thinking tiers (jev picks how much thinking a step needs)", () => {
    /** Routing answers plus jev's effort choice. */
    const effort = (capability: string, tier: string, confidence = 0.9): DecisionModel => {
      const routing = choose(capability);
      return {
        ask: async (state, questions) => {
          const result = await routing.ask(state, questions);
          result.answers.effort = { type: "choice", choice: tier, probabilities: { [tier]: confidence }, confidence };
          return result;
        },
      };
    };
    /** A chat model that records each request's reasoning effort. */
    const recording = (reply: string) => {
      const efforts: (string | undefined)[] = [];
      const model: ChatModel = {
        complete: async ({ effort: e }) => (efforts.push(e), { message: say(reply), usage: { input: 1, output: 1 } }),
      };
      return { model, efforts };
    };

    it("answers a quick question on the fast model", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "What is the capital of Australia?");
      const main = recording("Canberra.");
      const fast = recording("Canberra.");
      await engine(main.model, effort("GENERAL", "quick"), 60_000, undefined, { actionChat: fast.model }).execute(
        run.id,
      );
      expect(fast.efforts).toHaveLength(1);
      expect(main.efforts).toHaveLength(0);
      const routed = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "run.routed" } });
      expect(routed.payload).toMatchObject({ tier: "quick" });
    });

    it("stays careful when jev isn't sure the work is quick", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Explain quantum tunnelling");
      const main = recording("…");
      const fast = recording("…");
      await engine(main.model, effort("GENERAL", "quick", 0.55), 60_000, undefined, { actionChat: fast.model }).execute(
        run.id,
      );
      expect(main.efforts).toEqual([undefined]);
      expect(fast.efforts).toHaveLength(0);
    });

    it("gives hard work more reasoning, and never reviews or codes on the quick tier", async () => {
      const seed = await seedAgent(prisma);
      const deep = await createRun(prisma, seed, "Find the race condition in this design");
      const main = recording("Found it.");
      const fast = recording("x");
      await engine(main.model, effort("GENERAL", "deep"), 60_000, undefined, { actionChat: fast.model }).execute(
        deep.id,
      );
      expect(main.efforts).toEqual(["medium"]);

      const review = await createRun(prisma, seed, "Review PR 12");
      const reviewer = recording("Reviewed.");
      await engine(reviewer.model, effort("GITHUB", "quick"), 60_000, undefined, { actionChat: fast.model }).execute(
        review.id,
      );
      expect(reviewer.efforts).toEqual([undefined]); // the main model at its normal effort
      expect(fast.efforts).toHaveLength(0);
    });
  });

  describe("requests that follow another run", () => {
    const finished = async (seed: Awaited<ReturnType<typeof seedAgent>>, objective: string, agentId?: string) => {
      const earlier = await createRun(
        prisma,
        agentId ? { ...seed, agent: { ...seed.agent, id: agentId } } : seed,
        objective,
      );
      return prisma.run.update({
        where: { id: earlier.id },
        data: { status: "SUCCEEDED", summary: "Done.", finishedAt: new Date() },
      });
    };
    /** jev's routing answers, plus whether it judged the request a continuation. */
    const judging = (continues: number): DecisionModel => {
      const routing = choose("GENERAL", true);
      return {
        ask: async (state, questions) => {
          const result = await routing.ask(state, questions);
          if ("continues_previous" in questions) result.answers.continues_previous = { type: "noul", noul: continues };
          return result;
        },
      };
    };

    it("keeps an unrelated earlier request out of the plan and the prompts", async () => {
      const seed = await seedAgent(prisma);
      const earlier = await finished(seed, "Write an implementation MD for creating an AI agent");
      const run = await createRun(prisma, seed, "Review my open pull requests");
      await prisma.run.update({ where: { id: run.id }, data: { previousRunId: earlier.id } });
      const chat = new FakeChat((messages) => {
        if (messages[0]!.content?.includes("submit_plan")) {
          return {
            role: "assistant",
            content: null,
            toolCalls: [
              {
                id: "p",
                name: "submit_plan",
                arguments: JSON.stringify({
                  tasks: [
                    { key: "a", title: "Review PRs", objective: "Review my open pull requests", capability: "GITHUB" },
                    { key: "b", title: "Notes", objective: "Summarize", capability: "DESKTOP", dependsOn: ["a"] },
                  ],
                }),
              },
            ],
          };
        }
        return say("Done.");
      });
      await engine(chat, judging(0.08)).execute(run.id);

      const everything = JSON.stringify(chat.calls);
      expect(everything).not.toContain("implementation MD"); // not in the plan request, nor any step's prompt
      const log = await prisma.runEvent.findFirst({ where: { runId: run.id, type: "log" } });
      expect(log?.payload).toMatchObject({ message: "Treated as a new request, not a follow-up." });
    });

    it("gives a real follow-up the earlier request, as context the plan must not redo", async () => {
      const seed = await seedAgent(prisma);
      const earlier = await finished(seed, "Create a folder on my desktop");
      const run = await createRun(prisma, seed, "call it portfolio");
      await prisma.run.update({ where: { id: run.id }, data: { previousRunId: earlier.id } });
      const chat = new FakeChat((messages) => {
        if (messages[0]!.content?.includes("submit_plan")) return say("no plan");
        return say("Done.");
      });
      await engine(chat, judging(0.93)).execute(run.id);
      const planRequest = chat.calls.find((c) => c[0]!.content?.includes("submit_plan"));
      expect(planRequest?.[1]!.content).toContain("for context only; it was already handled, so plan no steps for it");
      const step = chat.calls.at(-1)!.find((m) => m.role === "user")!.content!;
      expect(step).toContain('They asked: "Create a folder on my desktop"');
    });

    it("never treats another agent's run as what this one continues", async () => {
      const seed = await seedAgent(prisma);
      const other = await prisma.agent.create({
        data: {
          workspaceId: seed.workspace.id,
          name: "Other",
          sortName: "other",
          description: "Something else",
          createdById: seed.user.id,
        },
      });
      const earlier = await finished(seed, "Write an implementation MD", other.id);
      const run = await createRun(prisma, seed, "What is the capital of France?");
      await prisma.run.update({ where: { id: run.id }, data: { previousRunId: earlier.id } });
      const asked: string[][] = [];
      const routing = choose("GENERAL");
      const chat = new FakeChat(() => say("Paris."));
      await engine(chat, { ask: async (st, q) => (asked.push(Object.keys(q)), routing.ask(st, q)) }).execute(run.id);
      expect(JSON.stringify(chat.calls)).not.toContain("implementation MD");
      expect(asked[0]).not.toContain("continues_previous");
    });
  });

  describe("memory (ADR 0010)", () => {
    it("recalls the person's own memories and recent runs into the agent's instructions", async () => {
      const seed = await seedAgent(prisma);
      const other = await prisma.user.create({ data: { name: "Grace", email: `grace-${Date.now()}@example.com` } });
      await prisma.agentMemory.createMany({
        data: [
          {
            workspaceId: seed.workspace.id,
            userId: seed.user.id,
            kind: "PREFERENCE",
            subject: "favorite song",
            content: "Their favourite song is “Galat Karam”.",
          },
          {
            workspaceId: seed.workspace.id,
            userId: other.id,
            kind: "PREFERENCE",
            subject: "favorite song",
            content: "Their favourite song is “Someone Else's Song”.",
          },
        ],
      });
      const earlier = await createRun(prisma, seed, "Open chrome and play galat karam");
      await prisma.run.update({
        where: { id: earlier.id },
        data: { status: "SUCCEEDED", summary: "Played Galat Karam on YouTube.", finishedAt: new Date() },
      });
      const run = await createRun(prisma, seed, "Play my favourite song on YouTube");
      const chat = new FakeChat(() => say("Playing Galat Karam."));
      const memory = new AgentMemoryService(prisma as PrismaService, null, null, logger);
      await engine(chat, choose("GENERAL"), 60_000, undefined, { memory }).execute(run.id);

      const system = chat.calls[0]![0]!.content!;
      expect(system).toContain("Their favourite song is “Galat Karam”.");
      expect(system).toContain(
        'asked: "Open chrome and play galat karam" (succeeded) → Played Galat Karam on YouTube.',
      );
      expect(system).not.toContain("Someone Else's Song");
      const recalled = await prisma.runEvent.findFirstOrThrow({ where: { runId: run.id, type: "memory.recalled" } });
      expect(recalled.payload).toEqual({ count: 2 });
      expect(
        await prisma.agentMemory.findFirstOrThrow({ where: { userId: seed.user.id }, select: { useCount: true } }),
      ).toEqual({ useCount: 1 });
    });

    it("learns once from a finished run, keeping only safe facts the person stated", async () => {
      const seed = await seedAgent(prisma);
      const run = await createRun(prisma, seed, "Play Galat Karam, it's my favourite song. My password is hunter2.");
      await prisma.runMessage.create({
        data: { workspaceId: seed.workspace.id, runId: run.id, text: "Also, always use Safari from now on" },
      });
      await prisma.run.update({
        where: { id: run.id },
        data: { status: "SUCCEEDED", summary: "Playing it.", finishedAt: new Date() },
      });
      const browser = await prisma.agentMemory.create({
        data: {
          workspaceId: seed.workspace.id,
          userId: seed.user.id,
          kind: "INSTRUCTION",
          subject: "preferred browser",
          content: "Always open links in Chrome.",
        },
      });
      const chat = new FakeChat(() => ({
        role: "assistant",
        content: null,
        toolCalls: [
          {
            id: "c1",
            name: "save_memories",
            arguments: JSON.stringify({
              operations: [
                {
                  op: "add",
                  kind: "PREFERENCE",
                  subject: "Favourite Song",
                  content: "Their favourite song is “Galat Karam”.",
                },
                { op: "add", kind: "FACT", subject: "password", content: "Their password is hunter2." },
                { op: "update", id: browser.id, content: "Always open links in Safari." },
                { op: "delete", id: "00000000-0000-0000-0000-000000000000" },
              ],
            }),
          },
        ],
      }));
      const memory = new AgentMemoryService(prisma as PrismaService, chat, null, logger);
      await memory.learn(run.id);
      await memory.learn(run.id); // already learned: no second model call

      expect(chat.calls).toHaveLength(1);
      expect(chat.calls[0]![0]!.content).toBe(LEARN_PROMPT);
      expect(chat.calls[0]![1]!.content).toContain("Also, always use Safari from now on");
      const stored = await prisma.agentMemory.findMany({
        where: { userId: seed.user.id },
        orderBy: { subject: "asc" },
        select: { subject: true, content: true, sourceRunId: true },
      });
      expect(stored).toEqual([
        { subject: "favorite song", content: "Their favourite song is “Galat Karam”.", sourceRunId: run.id },
        { subject: "preferred browser", content: "Always open links in Safari.", sourceRunId: run.id },
      ]);
      expect((await prisma.run.findUniqueOrThrow({ where: { id: run.id } })).memoryProcessedAt).not.toBeNull();
    });
  });
});
