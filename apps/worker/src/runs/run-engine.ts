import { type Capability, isTerminalRunStatus, TERMINAL_TASK_STATUSES, type TaskStatus } from "@agentos/contracts";
import { type Logger } from "pino";
import { type CapabilityRegistry } from "../capabilities/registry";
import { type AgentMemoryService } from "../memory/memory";
import { resolveCapability, truncate } from "../capabilities/types";
import { type PrismaService } from "../infrastructure/infrastructure.module";
import {
  type ChatModel,
  type DecisionAnswer,
  type DecisionModel,
  type DecisionQuestion,
  ModelError,
  type ToolCall,
} from "../models/types";
import { parseDirectCommand, splitClauses } from "./fast-path";
import { actionQuestions, actionState, type PlannedAction, readActions, writeContent } from "./jev-actions";
import { RunInbox, type RunSignals } from "./interrupts";
import { RunLatency } from "./latency";
import { stepTier, type Tier } from "./tiers";
import { CONFIDENTIALITY, redactInternals } from "./redact";
import { plan, route, type PlannedTask } from "./planner";
import { type RunStore } from "./run-store";
import { type ExecutorRun, type ExecutorTask, TaskExecutor, type TaskOutcome } from "./task-executor";

export interface EngineConfig {
  runTimeoutMs: number;
  /** Active time for a run with a browser step (applying to several jobs takes long); runTimeoutMs if unset. */
  browserRunTimeoutMs?: number;
  maxSteps: number;
  /** OpenAI tokens a run may use in total. */
  maxTokens?: number;
  maxParallelTasks: number;
  /** How often to check for cancellation and the deadline while tasks execute. */
  watchIntervalMs: number;
  /** How long planning may take before the request runs as one step; PLAN_TIMEOUT_MS if unset. */
  planTimeoutMs?: number;
}

type StopReason = "cancel" | "timeout";

/** How long after a run a new request can still continue it ("call it portfolio"). */
export const FOLLOW_UP_WINDOW_MS = 10 * 60_000;
/** The jev question that decides whether a request really continues the previous one. */
const CONTINUES = "continues_previous";
/** Planning never holds a run up longer than this; past it the request runs as one step. */
export const PLAN_TIMEOUT_MS = 6_000;
const AGENT = "agent";
/** jev must be at least this sure before a request that named no agent goes to another one (ADR 0016). */
export const AGENT_CONFIDENCE = 0.5;

const NO_MODEL =
  "This DoStack server has no AI service set up yet, so agents can't run. Ask whoever runs it to finish the setup.";

/**
 * Drives one run from QUEUED to a terminal status. Safe to call repeatedly:
 * every step is persisted, so a re-queued run (after an approval, a restart,
 * or a lost job) continues from where it stopped. Callers must hold the run lock.
 */
export class RunEngine {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: RunStore,
    private readonly registry: CapabilityRegistry,
    private readonly chat: ChatModel | null,
    private readonly decision: DecisionModel | null,
    private readonly config: EngineConfig,
    private readonly logger: Logger,
    private readonly extras: {
      memory?: AgentMemoryService | null;
      signals?: RunSignals | null;
      /** A fast model for desktop steps (ADR 0011); the main chat model when unset. */
      actionChat?: ChatModel | null;
    } = {},
  ) {}

  async execute(runId: string): Promise<void> {
    const row = await this.prisma.run.findUnique({
      where: { id: runId },
      include: {
        agent: { select: { name: true, description: true } },
        workspace: { select: { autoApproveScripts: true } },
        createdBy: { select: { name: true, email: true } },
        previousRun: {
          select: {
            objective: true,
            status: true,
            summary: true,
            errorSummary: true,
            agentId: true,
            finishedAt: true,
            createdAt: true,
          },
        },
      },
    });
    if (!row || isTerminalRunStatus(row.status)) return;
    const run: ExecutorRun = {
      id: row.id,
      workspaceId: row.workspaceId,
      userId: row.createdById,
      person: row.createdBy ? { name: row.createdBy.name, email: row.createdBy.email } : null,
      objective: row.objective,
      agent: row.agent,
      autoApproveScripts: row.workspace.autoApproveScripts,
      spoken: row.inputSource === "VOICE",
      pickAgent: row.pickAgent,
      // Only a recent run of the same agent can be what this one continues; anything else is unrelated
      // context that would mix two requests together.
      previous:
        row.previousRun &&
        row.previousRun.agentId === row.agentId &&
        Date.now() - (row.previousRun.finishedAt ?? row.previousRun.createdAt).getTime() < FOLLOW_UP_WINDOW_MS
          ? {
              objective: row.previousRun.objective,
              status: row.previousRun.status,
              outcome: row.previousRun.summary ?? row.previousRun.errorSummary,
            }
          : undefined,
    };
    let recalled: Promise<string | null> | undefined;
    run.memory = () => (recalled ??= this.recall(run, row.createdById));
    const latency = new RunLatency(row.createdAt.getTime());
    latency.resumed = row.status !== "QUEUED";
    latency.mark("picked");
    run.latency = latency;

    try {
      if (row.status === "CANCEL_REQUESTED") return await this.stop(run, "cancel");
      if (row.status === "WAITING_FOR_APPROVAL") {
        const pending = await this.prisma.approvalRequest.count({ where: { runId, status: "PENDING" } });
        if (pending > 0) return;
        if (!(await this.store.transition(run, "RUNNING", { reason: "Approvals decided." }))) return;
      }
      if (row.status === "QUEUED") {
        const now = Date.now();
        // Straight to running: most requests are one step (a question is answered right away), and choosing
        // the agent and approach is part of the work, not a separate "planning" stage people wait through.
        // A continued run (ADR 0017) keeps when it first started; its new step gets a fresh deadline.
        const started = await this.store.transition(run, "RUNNING", {
          data: {
            startedAt: row.startedAt ?? new Date(now),
            deadlineAt: new Date(now + this.config.runTimeoutMs),
            remainingMs: null,
          },
        });
        if (!started) return;
      }
      await this.resumeDeadline(runId);

      if (!this.chat) {
        this.logger.warn({ runId }, "OPENAI_API_KEY isn't set; add it to .env and restart the worker");
        return await this.fail(run, NO_MODEL);
      }
      const chat = this.chat;

      if ((await this.prisma.task.count({ where: { runId } })) === 0) await this.planRun(run, chat);
      latency.mark("planned");
      // Runs queued before this change (or resumed mid-plan) may still be in PLANNING.
      if ((await this.store.status(runId)) === "PLANNING") {
        await this.store.transition(run, "RUNNING");
      }
      await this.schedule(
        run,
        new TaskExecutor(
          this.prisma,
          this.store,
          chat,
          this.registry,
          this.config.maxSteps,
          this.config.maxTokens,
          this.extras.actionChat ? { DESKTOP: this.extras.actionChat } : {},
          this.extras.actionChat ?? null,
        ),
      );
    } catch (error) {
      if (error instanceof ModelError) {
        this.logger.warn({ runId, detail: error.detail }, "Run failed: model provider error");
        return await this.fail(run, error.message);
      }
      this.logger.error({ err: error, runId }, "Run failed with an unexpected error");
      await this.fail(run, "The worker hit an unexpected error while running this.");
    } finally {
      await this.recordLatency(run, latency);
    }
  }

  /** Internal only (the public projection drops it): where this pass's time went, for latency reports. */
  private async recordLatency(run: ExecutorRun, latency: RunLatency): Promise<void> {
    if (!latency.recorded) return;
    latency.mark("stopped");
    const payload = latency.toPayload();
    this.logger.info({ runId: run.id, ...payload }, "Run latency");
    await this.store.emit(run, "run.latency", payload).catch(() => undefined);
  }

  /** Private context about the person who started the run. Memory problems never fail a run. */
  private async recall(run: ExecutorRun, userId: string | null): Promise<string | null> {
    if (!this.extras.memory) return null;
    try {
      const { context, count } = await this.extras.memory.recall({
        runId: run.id,
        workspaceId: run.workspaceId,
        userId,
        objective: run.objective,
      });
      // Internal-only event (the public projection drops it): how much context the agent got, never what.
      if (count > 0) await this.store.emit(run, "memory.recalled", { count });
      return context;
    } catch (error) {
      this.logger.warn({ err: error, runId: run.id }, "Memory recall failed; continuing without it");
      return null;
    }
  }

  /** A run resumed after waiting for approval gets back the active time it had left. */
  private async resumeDeadline(runId: string): Promise<void> {
    const run = await this.prisma.run.findUniqueOrThrow({
      where: { id: runId },
      select: { deadlineAt: true, remainingMs: true },
    });
    if (!run.deadlineAt) {
      const remaining = run.remainingMs ?? this.config.runTimeoutMs;
      await this.prisma.run.update({
        where: { id: runId },
        data: { deadlineAt: new Date(Date.now() + remaining), remainingMs: null },
      });
    }
  }

  private async available(workspaceId: string): Promise<Capability[]> {
    const ids: Capability[] = [];
    for (const capability of this.registry.all()) {
      if (!(await capability.unavailableReason({ workspaceId }))) ids.push(capability.id);
    }
    return ids;
  }

  private async planRun(run: ExecutorRun, chat: ChatModel): Promise<void> {
    if (await this.planDirect(run)) return;
    // Recall memory while routing decides, instead of after it (the first step needs both).
    void run.memory?.();
    const available = await this.available(run.workspaceId);
    // One jev request answers everything at once: the capability, the desktop actions themselves
    // (jev-actions.ts), and whether this really continues the previous request.
    const clauses = this.decision && available.includes("DESKTOP") ? splitClauses(run.objective) : null;
    const questions: Record<string, DecisionQuestion> = clauses ? actionQuestions(clauses) : {};
    const state: Record<string, unknown> = clauses ? actionState(run.objective, clauses) : {};
    if (run.previous && this.decision) {
      state.previous_request = truncate(run.previous.objective, 1_000);
      state.previous_result = truncate(run.previous.outcome ?? "", 1_000);
      questions[CONTINUES] = {
        type: "noul",
        instructions:
          'Is `objective` a reply to or a continuation of `previous_request`: it answers a question in `previous_result`, adds to that same task, or refers to its result with words like "it" or "that"? A new, separate task is not a continuation, even if it is about something similar.',
        criteria: {
          true: "Continues or answers the previous request",
          false: "A new, separate request",
        },
      };
    }
    const agents = run.pickAgent && this.decision ? await this.agentChoices(run) : [];
    if (agents.length > 1) {
      questions[AGENT] = {
        type: "choice",
        instructions:
          "Which of the person's agents should do `objective`? Each option is an agent's name and the job it was given. Pick the one whose job fits the request best.",
        // Short keys (agent_1, …) rather than ids: they're what jev answers with.
        criteria: Object.fromEntries(
          agents.map((a, index) => [`agent_${index + 1}`, `${a.name}: ${truncate(a.description, 300)}`]),
        ),
      };
    }
    const extra = Object.keys(questions).length ? { state, questions } : undefined;
    // An agent is still being chosen: the capability follows from the request alone.
    const description = agents.length > 1 ? "" : run.agent.description;
    const input = { description, objective: run.objective, available };
    let routing: Awaited<ReturnType<typeof route>>;
    try {
      routing = await route(input, { decision: this.decision, chat }, extra);
    } catch (error) {
      // jev is an advisor here: if it's unavailable, OpenAI routes instead of failing the run.
      if (!(error instanceof ModelError) || !this.decision) throw error;
      await this.store.emit(run, "log", {
        level: "warn",
        message: `jev is unavailable: ${error.detail} OpenAI chose the capability instead.`,
      });
      routing = await route(input, { decision: null, chat });
    }
    run.latency?.mark("routed");
    if (run.latency) run.latency.route = routing.via;
    if (routing.usage.typesafe) await this.store.addUsage(run.id, "typesafe", routing.usage.typesafe);
    if (routing.usage.openai) await this.store.addUsage(run.id, "openai", routing.usage.openai);
    if (agents.length > 1) await this.handToAgent(run, agents, routing.extra?.[AGENT]);
    const continues = routing.extra?.[CONTINUES];
    if (run.previous && continues?.type === "noul" && continues.noul < 0.5) {
      // A new request: the earlier one must not leak into its plan or its prompts.
      run.previous = undefined;
      await this.store.emit(run, "log", { level: "info", message: "Treated as a new request, not a follow-up." });
    }
    // Actions jev fully understood stand on their own ("reduce the volume to 50%" right after playing a
    // song): a part that needs an earlier run's result ("open it") never reads as a complete action.
    const actions = clauses && routing.extra ? readActions(clauses, routing.extra) : null;
    if (actions) {
      const previous = run.previous;
      run.previous = undefined;
      if (await this.planActions(run, actions, chat)) return;
      run.previous = previous;
    }
    await this.store.emit(run, "run.routed", {
      capability: routing.capability,
      confidence: routing.confidence,
      multiStep: routing.multiStep,
      via: routing.via,
      tier: routing.tier,
      ...(routing.via === "openai" && {
        note: this.decision
          ? "jev was unavailable, so OpenAI chose the capability."
          : "TYPESAFE_API_KEY isn't set, so OpenAI chose the capability.",
      }),
    });

    let tasks: PlannedTask[] = [
      {
        key: "t1",
        title: truncate(run.objective.split("\n")[0] ?? run.objective, 117),
        objective: run.objective,
        capability: routing.capability,
        dependsOn: [],
      },
    ];
    if (run.previous) {
      // A real follow-up ("yes, call it portfolio") needs the request it answers, as context only.
      input.objective = `${run.objective}\n\n(Earlier request, for context only; it was already handled, so plan no steps for it: ${truncate(run.previous.objective, 1_000)})`;
    }
    // A plan only pays off across capabilities that act (GENERAL only writes text, which every step's
    // model can do): with one of those, the planning call (~10 s) would only be merged back into one step.
    const acting = available.filter((id) => id !== "GENERAL");
    // Browser work happens in one tab, one action after another, with the resume and search tools at hand:
    // split into steps it loses its place, and a planner tends to add work nobody asked for (research
    // write-ups, trackers, cold emails). It runs as one step.
    if (routing.multiStep && acting.length > 1 && routing.capability !== "BROWSER") {
      // Planning is a short structured answer: the fast model writes it in about a second, where the main
      // reasoning model took 7–21 s (measured) for plans that were mostly one step anyway. Capped, so a slow
      // answer never holds the run up: without a plan it runs as one step, which most requests are.
      try {
        const planned = await plan(
          input,
          this.extras.actionChat ?? chat,
          AbortSignal.timeout(this.config.planTimeoutMs ?? PLAN_TIMEOUT_MS),
        );
        await this.store.addUsage(run.id, "openai", planned.usage);
        // Steps only pay off when they use different capabilities (or can run in parallel across them).
        // A plan that stays within one capability runs faster as one task: one tool loop, no summary call.
        if (planned.tasks && new Set(planned.tasks.map((t) => t.capability)).size > 1) tasks = planned.tasks;
        else if (planned.tasks?.[0]) tasks = [{ ...tasks[0]!, capability: planned.tasks[0].capability }];
      } catch (error) {
        this.logger.warn({ runId: run.id, err: error }, "Planning was slow or failed; running as one step");
        await this.store.emit(run, "log", { level: "info", message: "Ran as one step: planning took too long." });
      }
    }

    await this.createTasks(run, tasks, routing.tier);
  }

  /** The workspace's active agents jev may hand an unaddressed request to (at most 254, newest first). */
  private async agentChoices(
    run: ExecutorRun,
  ): Promise<{ id: string; name: string; description: string; currentVersion: number }[]> {
    return this.prisma.agent.findMany({
      where: { workspaceId: run.workspaceId, status: "ACTIVE" },
      select: { id: true, name: true, description: true, currentVersion: true },
      orderBy: { updatedAt: "desc" },
      take: 254,
    });
  }

  /**
   * A request that named no agent goes to the one jev judged the best fit; if jev wasn't sure, it stays with
   * the person's most recent agent (what the run was created with). Either way people see who took it.
   */
  private async handToAgent(
    run: ExecutorRun,
    agents: { id: string; name: string; description: string; currentVersion: number }[],
    answer: DecisionAnswer | undefined,
  ): Promise<void> {
    const current = await this.prisma.run.findUniqueOrThrow({ where: { id: run.id }, select: { agentId: true } });
    const picked =
      answer?.type === "choice" && answer.confidence >= AGENT_CONFIDENCE
        ? agents[Number(answer.choice.replace(/^agent_/, "")) - 1]
        : undefined;
    const chosen = picked ?? agents.find((a) => a.id === current.agentId);
    if (!chosen) return;
    await this.prisma.run.update({
      where: { id: run.id },
      data: { agentId: chosen.id, agentVersion: chosen.currentVersion, pickAgent: false },
    });
    run.agent = { name: chosen.name, description: chosen.description };
    run.pickAgent = false;
    await this.store.emit(run, "run.agent_picked", {
      agentId: chosen.id,
      name: chosen.name,
      confidence: answer?.type === "choice" ? answer.confidence : null,
    });
  }

  /**
   * The fast path (fast-path.ts): a request every part of which is a clear desktop command becomes one
   * step whose first turn is those calls: no routing, planning or model call before the first action.
   * Not for follow-ups, which answer an earlier run and need its context.
   */
  private async planDirect(run: ExecutorRun): Promise<boolean> {
    const calls = parseDirectCommand(run.objective);
    if (!calls) return false;
    if (!(await this.desktopHas(run.workspaceId, calls))) return false;
    const preset: ToolCall[] = calls.map((call, index) => ({
      id: `direct-${index + 1}`,
      name: call.name,
      arguments: JSON.stringify(call.args),
    }));
    // A command understood completely stands on its own, even right after another run.
    run.previous = undefined;
    run.latency?.mark("routed");
    if (run.latency) run.latency.route = "fast";
    await this.store.emit(run, "run.routed", {
      capability: "DESKTOP",
      confidence: 1,
      multiStep: false,
      via: "fast",
    });
    const title = truncate(run.objective.split("\n")[0] ?? run.objective, 117);
    await this.createTasks(run, [
      { key: "t1", title, objective: run.objective, capability: "DESKTOP", dependsOn: [], preset },
    ]);
    return true;
  }

  /**
   * jev was sure of every action: one desktop step whose first turn is those calls (like the fast path),
   * after OpenAI writes any content they need. Returns false (the model path takes over) if writing fails.
   */
  /**
   * Whether DESKTOP is usable for this workspace and the machine doing it has every one of these tools: a
   * Windows PC has no Notes or Reminders (ADR 0015), so such requests take the model path instead.
   */
  private async desktopHas(workspaceId: string, calls: { name: string }[]): Promise<boolean> {
    const desktop = this.registry.get("DESKTOP");
    if (!desktop || (await desktop.unavailableReason({ workspaceId }))) return false;
    const { tools } = await resolveCapability(desktop, { workspaceId });
    return calls.every((call) => tools.some((tool) => tool.name === call.name));
  }

  private async planActions(run: ExecutorRun, actions: PlannedAction[], chat: ChatModel): Promise<boolean> {
    if (!(await this.desktopHas(run.workspaceId, actions))) return false;
    const writer = this.extras.actionChat ?? chat;
    let written: Awaited<ReturnType<typeof writeContent>>[];
    try {
      written = await Promise.all(
        actions.map((action) =>
          writeContent(writer, action, { objective: run.objective, spoken: run.spoken === true }),
        ),
      );
    } catch (error) {
      this.logger.warn({ runId: run.id, err: error }, "Writing content for jev's actions failed; using the model path");
      return false;
    }
    if (written.some((w) => w === null)) return false;
    for (const w of written)
      if (w && w.usage.input + w.usage.output > 0) await this.store.addUsage(run.id, "openai", w.usage);
    if (run.latency) run.latency.route = "jev-actions";
    await this.store.emit(run, "run.routed", {
      capability: "DESKTOP",
      confidence: null,
      multiStep: false,
      via: "jev",
      actions: actions.map((a) => a.name),
    });
    const preset: ToolCall[] = actions.map((action, index) => ({
      id: `jev-${index + 1}`,
      name: action.name,
      arguments: JSON.stringify(written[index]!.args),
    }));
    const title = truncate(run.objective.split("\n")[0] ?? run.objective, 117);
    await this.createTasks(run, [
      { key: "t1", title, objective: run.objective, capability: "DESKTOP", dependsOn: [], preset },
    ]);
    return true;
  }

  private async createTasks(
    run: ExecutorRun,
    tasks: (PlannedTask & { preset?: ToolCall[] })[],
    tier: Tier | null = null,
  ): Promise<void> {
    const ids = new Map<string, string>();
    for (const [position, task] of tasks.entries()) {
      const created = await this.prisma.task.create({
        data: {
          runId: run.id,
          key: task.key,
          position,
          title: task.title,
          objective: task.objective,
          capability: task.capability,
          dependsOn: [],
          ...((task.preset || tier) && {
            state: {
              messages: [],
              steps: 0,
              seenMessages: [],
              ...(tier && { tier: stepTier(task.capability, tier) }),
              ...(task.preset && {
                preset: task.preset.map(({ id, name, arguments: args }) => ({ id, name, arguments: args })),
              }),
            },
          }),
        },
      });
      ids.set(task.key, created.id);
    }
    for (const task of tasks) {
      if (task.dependsOn.length === 0) continue;
      await this.prisma.task.update({
        where: { id: ids.get(task.key)! },
        data: { dependsOn: task.dependsOn.map((key) => ids.get(key)!) },
      });
    }
    const browserTimeout = this.config.browserRunTimeoutMs;
    if (browserTimeout && tasks.some((task) => task.capability === "BROWSER")) {
      const current = await this.prisma.run.findUnique({ where: { id: run.id }, select: { startedAt: true } });
      const start = current?.startedAt?.getTime() ?? Date.now();
      await this.prisma.run.updateMany({
        where: { id: run.id, deadlineAt: { not: null } },
        data: { deadlineAt: new Date(start + browserTimeout) },
      });
    }
    await this.store.emit(run, "plan.created", {
      tasks: tasks.map((t) => ({ key: t.key, title: t.title, capability: t.capability, dependsOn: t.dependsOn })),
    });
  }

  /**
   * Runs ready tasks (all dependencies succeeded) in parallel, up to the
   * limit, until everything is finished, the run must wait for approval, or
   * it is cancelled / times out. Tasks whose dependencies failed are skipped.
   */
  private async schedule(run: ExecutorRun, executor: TaskExecutor): Promise<void> {
    const controller = new AbortController();
    const inbox = new RunInbox();
    let stopReason: StopReason | null = null;
    const check = () =>
      void this.checkStop(run.id).then((reason) => {
        if (reason && !stopReason) {
          stopReason = reason;
          controller.abort();
        }
      });
    // Signals make interrupts and cancels near-instant; the poll covers a missed signal.
    const unsubscribe = this.extras.signals?.on(run.id, (signal) =>
      signal === "cancel" ? check() : inbox.interrupt(),
    );
    const watch = setInterval(() => {
      check();
      void this.prisma.runMessage
        .findFirst({
          where: { runId: run.id, deliveredAt: null },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        })
        .then((message) => message && inbox.interrupt(message.id))
        .catch(() => undefined);
    }, this.config.watchIntervalMs);
    const parkedThisPass = new Set<string>();

    try {
      for (;;) {
        stopReason ??= await this.checkStop(run.id);
        if (stopReason) return await this.stop(run, stopReason);

        const tasks = await this.prisma.task.findMany({ where: { runId: run.id }, orderBy: { position: "asc" } });
        const byId = new Map(tasks.map((t) => [t.id, t]));

        for (const task of tasks) {
          if (TERMINAL_TASK_STATUSES.includes(task.status)) continue;
          const blocked = task.dependsOn.some((dep) =>
            ["FAILED", "SKIPPED", "CANCELLED", "TIMED_OUT"].includes(byId.get(dep)?.status ?? "FAILED"),
          );
          if (blocked) {
            await this.store.setTaskStatus(
              run,
              task,
              "SKIPPED",
              { finishedAt: new Date() },
              "An earlier step didn't succeed.",
            );
          }
        }

        const ready = tasks.filter(
          (task) =>
            !TERMINAL_TASK_STATUSES.includes(task.status) &&
            !parkedThisPass.has(task.id) &&
            task.dependsOn.every((dep) => byId.get(dep)?.status === "SUCCEEDED"),
        );

        if (ready.length === 0) {
          const waiting = tasks.some((t) => t.status === "WAITING_FOR_APPROVAL");
          if (waiting) {
            if (await this.park(run)) return;
            parkedThisPass.clear(); // approvals were decided meanwhile: resume those tasks
            continue;
          }
          if (tasks.every((t) => TERMINAL_TASK_STATUSES.includes(t.status))) {
            // The person said something no step got to hear: handle it as one more step before finishing.
            if (await this.addFollowUp(run, tasks)) continue;
            if (await this.finish(run)) return;
            continue;
          }
          return; // nothing runnable (shouldn't happen); the sweeper retries later
        }

        const batch = ready.slice(0, this.config.maxParallelTasks);
        const outcomes = await Promise.all(
          batch.map(async (task): Promise<[ExecutorTask, TaskOutcome]> => {
            const deps = task.dependsOn
              .map((dep) => byId.get(dep))
              .filter((dep) => dep !== undefined)
              .map((dep) => ({ title: dep.title, output: dep.output ?? "" }));
            return [task, await executor.run(run, task, deps, controller.signal, inbox)];
          }),
        );

        for (const [task, outcome] of outcomes) {
          if (outcome.kind === "succeeded") {
            await this.store.setTaskStatus(run, task, "SUCCEEDED", { output: outcome.output, finishedAt: new Date() });
          } else if (outcome.kind === "failed") {
            const error = redactInternals(outcome.error);
            await this.store.setTaskStatus(run, task, "FAILED", { error, finishedAt: new Date() }, error);
          } else if (outcome.kind === "parked") {
            parkedThisPass.add(task.id);
          }
        }
      }
    } finally {
      clearInterval(watch);
      unsubscribe?.();
    }
  }

  /**
   * Turns messages that arrived after every step had finished into a follow-up step (it sees the earlier
   * steps' results). Returns false when there is nothing undelivered.
   */
  private async addFollowUp(
    run: ExecutorRun,
    tasks: { id: string; status: TaskStatus; capability: Capability; position: number }[],
  ): Promise<boolean> {
    const fresh = await this.prisma.runMessage.findMany({
      where: { runId: run.id, deliveredAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, text: true },
    });
    if (fresh.length === 0) return false;
    const objective = fresh.map((m) => m.text).join("\n");
    let capability = tasks.at(-1)?.capability ?? "GENERAL";
    if (this.chat) {
      try {
        const routing = await route(
          { description: run.agent.description, objective, available: await this.available(run.workspaceId) },
          { decision: this.decision, chat: this.chat },
        );
        capability = routing.capability;
      } catch (error) {
        this.logger.warn({ runId: run.id, err: error }, "Routing a follow-up failed; reusing the last capability");
      }
    }
    const all = await this.prisma.runMessage.findMany({ where: { runId: run.id }, select: { id: true } });
    const key = `t${tasks.length + 1}`;
    await this.prisma.task.create({
      data: {
        runId: run.id,
        key,
        position: Math.max(-1, ...tasks.map((t) => t.position)) + 1,
        title: truncate(`Follow-up: ${objective.split("\n")[0] ?? objective}`, 117),
        objective,
        capability,
        dependsOn: tasks.filter((t) => t.status === "SUCCEEDED").map((t) => t.id),
        // Its objective already is these messages: don't hand them to it again as interrupts.
        state: { messages: [], steps: 0, seenMessages: all.map((m) => m.id) },
      },
    });
    await this.prisma.runMessage.updateMany({
      where: { id: { in: fresh.map((m) => m.id) }, deliveredAt: null },
      data: { deliveredAt: new Date() },
    });
    await this.store.emit(run, "plan.extended", { key, capability });
    return true;
  }

  private async checkStop(runId: string): Promise<StopReason | null> {
    const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { status: true, deadlineAt: true } });
    if (!run) return "cancel";
    if (run.status === "CANCEL_REQUESTED" || run.status === "CANCELLED") return "cancel";
    if (run.deadlineAt && run.deadlineAt.getTime() < Date.now()) return "timeout";
    return null;
  }

  /**
   * Parks the run until a person decides. Under the run lock, only if some
   * approval is still pending: if they were all decided in the meantime, the
   * run keeps going instead of waiting for a resume that already happened.
   */
  private async park(run: ExecutorRun): Promise<boolean> {
    const deadline = await this.prisma.run.findUniqueOrThrow({ where: { id: run.id }, select: { deadlineAt: true } });
    const remainingMs = deadline.deadlineAt ? Math.max(deadline.deadlineAt.getTime() - Date.now(), 60_000) : null;
    return this.store.transition(run, "WAITING_FOR_APPROVAL", {
      reason: "Waiting for a person to approve an action.",
      data: { deadlineAt: null, remainingMs },
      guard: async (tx) => (await tx.approvalRequest.count({ where: { runId: run.id, status: "PENDING" } })) > 0,
    });
  }

  private async stop(run: ExecutorRun, reason: StopReason): Promise<void> {
    const taskStatus: TaskStatus = reason === "cancel" ? "CANCELLED" : "TIMED_OUT";
    const tasks = await this.prisma.task.findMany({ where: { runId: run.id } });
    for (const task of tasks) {
      if (!TERMINAL_TASK_STATUSES.includes(task.status)) {
        await this.store.setTaskStatus(run, task, taskStatus, { finishedAt: new Date() });
      }
    }
    await this.prisma.approvalRequest.updateMany({
      where: { runId: run.id, status: "PENDING" },
      data: { status: "CANCELLED", resolvedAt: new Date() },
    });
    const message = reason === "cancel" ? "Cancelled before finishing." : "Stopped: the run reached its time limit.";
    await this.store.transition(run, reason === "cancel" ? "CANCELLED" : "TIMED_OUT", {
      reason: message,
      data: {
        finishedAt: new Date(),
        summary: message,
        ...(reason === "timeout" && { errorSummary: "The run reached its time limit." }),
      },
    });
  }

  private async fail(run: ExecutorRun, raw: string): Promise<void> {
    const message = redactInternals(raw);
    await this.store.emit(run, "run.error", { message });
    const tasks = await this.prisma.task.findMany({ where: { runId: run.id } });
    for (const task of tasks) {
      if (!TERMINAL_TASK_STATUSES.includes(task.status)) {
        await this.store.setTaskStatus(run, task, "FAILED", { finishedAt: new Date() });
      }
    }
    await this.prisma.approvalRequest.updateMany({
      where: { runId: run.id, status: "PENDING" },
      data: { status: "CANCELLED", resolvedAt: new Date() },
    });
    await this.store.transition(run, "FAILED", {
      reason: message,
      data: { finishedAt: new Date(), errorSummary: message },
    });
  }

  /** Returns false if a message arrived meanwhile: the caller then handles it instead of finishing. */
  private async finish(run: ExecutorRun): Promise<boolean> {
    const tasks = await this.prisma.task.findMany({ where: { runId: run.id }, orderBy: { position: "asc" } });
    const failed = tasks.filter((t) => t.status === "FAILED");
    let summary: string;
    if (tasks.length === 1) {
      summary = tasks[0]!.output ?? tasks[0]!.error ?? "Finished.";
    } else {
      summary = await this.summarize(run, tasks);
    }
    summary = redactInternals(summary);

    if (await this.undelivered(run.id)) return false;
    await this.store.emit(run, "run.summary", { text: truncate(summary, 4_000) });
    const errorSummary = failed[0]?.error ? redactInternals(`${failed[0].title}: ${failed[0].error}`) : null;
    const to = failed.length ? "FAILED" : "SUCCEEDED";
    const moved = await this.store.transition(run, to, {
      data: { finishedAt: new Date(), summary, errorSummary },
      // Under the run lock, which the API also takes to add a message: a run never finishes with one unread.
      guard: async (tx) => (await tx.runMessage.count({ where: { runId: run.id, deliveredAt: null } })) === 0,
    });
    // The check only advises (an internal event), so it runs after the person already has the result.
    if (moved) run.latency?.mark("stopped");
    if (moved && to === "SUCCEEDED") await this.verify(run, tasks, summary);
    return moved || isTerminalRunStatus(await this.store.status(run.id));
  }

  /**
   * jev's independent "was it done?" judgment, kept for operators (never shown, never blocking: Canny's
   * rule, facts decide and judgments advise). It reads the evidence, i.e. what each action actually
   * reported, not only the summary. Fast-path results come straight from the tools: nothing to judge.
   */
  private async verify(run: ExecutorRun, tasks: { id: string; state: unknown }[], summary: string): Promise<void> {
    const direct = tasks.length === 1 && (tasks[0]!.state as { direct?: unknown } | null)?.direct === true;
    if (!this.decision || direct) return;
    const results = await this.prisma.runEvent.findMany({
      where: { runId: run.id, type: "tool.result" },
      orderBy: { sequence: "asc" },
      take: 30,
      select: { payload: true },
    });
    const actions = results.map((r) => {
      const p = r.payload as { summary?: unknown; ok?: unknown };
      return { action: String(p.summary ?? ""), succeeded: p.ok === true };
    });
    try {
      const { answers, usage } = await this.decision.ask(
        { objective: run.objective, actions_taken: actions, result: truncate(summary, 6_000) },
        {
          accomplished: {
            type: "noul",
            instructions:
              "Do `actions_taken` and `result` show that `objective` was accomplished? Actions that didn't succeed don't count.",
            criteria: { true: "The evidence shows the objective was done", false: "Incomplete, failed, or unclear" },
          },
        },
      );
      await this.store.addUsage(run.id, "typesafe", usage);
      const answer = answers.accomplished;
      if (answer?.type === "noul") {
        await this.store.emit(run, "review.result", {
          check: "objective",
          probability: answer.noul,
          verdict: answer.noul >= 0.5 ? "accomplished" : "unclear",
        });
      }
    } catch (error) {
      await this.store.emit(run, "log", {
        level: "warn",
        message: error instanceof ModelError ? error.detail : "Verification skipped.",
      });
    }
  }

  private async undelivered(runId: string): Promise<boolean> {
    return (await this.prisma.runMessage.count({ where: { runId, deliveredAt: null } })) > 0;
  }

  private async summarize(
    run: ExecutorRun,
    tasks: { title: string; status: TaskStatus; output: string | null; error: string | null }[],
  ): Promise<string> {
    const steps = tasks
      .map((t) => `- ${t.title} [${t.status}]: ${truncate(t.output ?? t.error ?? "", 1_500)}`)
      .join("\n");
    if (!this.chat) return steps;
    try {
      const { message, usage } = await this.chat.complete({
        messages: [
          {
            role: "system",
            content: `Tell the user the outcome in a few sentences of plain everyday language. Lead with the results themselves (the answers, what was created or changed), not a description of the process. If a later step is a follow-up the person asked for while the run was going, its result is what they want most. Mention anything that failed or was skipped; when everything worked, don't say so.\n\n${CONFIDENTIALITY}`,
          },
          { role: "user", content: `Objective: ${run.objective}\n\nSteps:\n${steps}` },
        ],
      });
      await this.store.addUsage(run.id, "openai", usage);
      return message.content?.trim() || steps;
    } catch {
      return steps;
    }
  }
}
