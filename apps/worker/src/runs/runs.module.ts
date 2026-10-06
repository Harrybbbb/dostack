import { Inject, Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { isTerminalRunStatus, MEMORY_QUEUE, RUNS_QUEUE, type WorkerRuntime } from "@agentos/contracts";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { type Logger } from "pino";
import {
  createClaudeCodeCapability,
  createClaudeCodeLocalDiff,
} from "../capabilities/claude-code/claude-code.capability";
import { dispatchToRunner, onlineRunner, runnerAware } from "../capabilities/remote";
import { parseRoots } from "../capabilities/claude-code/folders";
import { desktopCapability } from "../capabilities/desktop/desktop.capability";
import { createGitHubCapability } from "../capabilities/github/github.capability";
import { createBrowserCapability } from "../capabilities/browser/browser.capability";
import { localBrowserUnavailable, PlaywrightEngine } from "../capabilities/browser/engine";
import { createCalendarCapability } from "../capabilities/google/calendar.capability";
import { createGmailCapability } from "../capabilities/google/gmail.capability";
import { createResumeReader } from "../capabilities/resume";
import { createGoogleClient } from "../capabilities/google/google-client";
import { generalCapability } from "../capabilities/general";
import { CapabilityRegistry } from "../capabilities/registry";
import { WORKER_CONFIG } from "../config/config.module";
import { type WorkerEnv } from "../config/env.schema";
import { PrismaService, REDIS } from "../infrastructure/infrastructure.module";
import { AgentMemoryService } from "../memory/memory";
import {
  ACTION_CHAT_MODEL,
  CHAT_MODEL,
  DECISION_MODEL,
  EMBEDDING_MODEL,
  ModelsModule,
  PROVIDER_HEALTH,
  WEB_SEARCH,
} from "../models/models.module";
import { type ProviderHealth } from "../models/provider-health";
import { type ChatModel, type DecisionModel, type EmbeddingModel, type WebSearch } from "../models/types";
import { LOGGER } from "../telemetry/logger";
import { RunSignals } from "./interrupts";
import { acquireRunLock, acquireWorkspaceSlot } from "./run-lock";
import { RunEngine } from "./run-engine";
import { RunStore } from "./run-store";
import { enqueueLearning, Sweeper } from "./sweeper";

export const CAPABILITIES = Symbol("CAPABILITIES");
/** Reports what this worker can do; published in its heartbeat for the Integrations page. */
export const RUNTIME_INFO = Symbol("RUNTIME_INFO");
export type RuntimeInfo = () => Promise<WorkerRuntime>;

/**
 * Consumes run ids from the queue. Each job takes the per-run lock, so a run
 * never executes twice at once; if the lock is taken, the current holder is
 * already working on it and the job is dropped.
 */
@Injectable()
export class RunsProcessor implements OnApplicationBootstrap, OnModuleDestroy {
  private worker: Worker | undefined;
  private queue: Queue | undefined;
  private memoryWorker: Worker | undefined;
  private memoryQueue: Queue | undefined;
  private readonly memory: AgentMemoryService;
  private readonly signals: RunSignals;
  private readonly connections: Redis[] = [];
  private sweeper: Sweeper | undefined;
  private engine: RunEngine;
  private store: RunStore;

  constructor(
    @Inject(WORKER_CONFIG) private readonly config: WorkerEnv,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    @Inject(CHAT_MODEL) chat: ChatModel | null,
    @Inject(DECISION_MODEL) decision: DecisionModel | null,
    @Inject(CAPABILITIES) registry: CapabilityRegistry,
    @Inject(EMBEDDING_MODEL) embeddings: EmbeddingModel | null,
    @Inject(ACTION_CHAT_MODEL) actionChat: ChatModel | null,
  ) {
    this.store = new RunStore(prisma, redis);
    this.memory = new AgentMemoryService(prisma, chat, embeddings, logger, config.MEMORY_ENABLED);
    this.signals = new RunSignals(this.connection());
    this.engine = new RunEngine(
      prisma,
      this.store,
      registry,
      chat,
      decision,
      {
        runTimeoutMs: config.RUN_TIMEOUT_SECONDS * 1000,
        browserRunTimeoutMs: config.RUN_TIMEOUT_SECONDS_BROWSER * 1000,
        maxSteps: config.RUN_MAX_STEPS,
        maxTokens: config.RUN_MAX_TOKENS,
        maxParallelTasks: config.RUN_MAX_PARALLEL_TASKS,
        watchIntervalMs: 2_000,
      },
      logger,
      { memory: this.memory, signals: this.signals, actionChat },
    );
  }

  private connection(): Redis {
    const client = new Redis(this.config.REDIS_URL, { maxRetriesPerRequest: null });
    client.on("error", () => undefined);
    this.connections.push(client);
    return client;
  }

  onApplicationBootstrap(): void {
    if (!this.config.OPENAI_API_KEY) {
      this.logger.warn("OPENAI_API_KEY is not set: runs will fail with a message asking for it");
    }
    if (!this.config.TYPESAFE_API_KEY) {
      this.logger.warn("TYPESAFE_API_KEY is not set: OpenAI will route runs and jev verification is skipped");
    }
    const connection = () => this.connection();
    void this.signals.start().catch((error: unknown) => {
      this.logger.warn({ err: error }, "Run control signals unavailable; interrupts fall back to polling");
    });
    this.queue = new Queue(RUNS_QUEUE, { connection: connection() });
    this.memoryQueue = new Queue(MEMORY_QUEUE, { connection: connection() });
    // Learning runs on its own queue, after the run has finished, so it never delays one.
    this.memoryWorker = new Worker(MEMORY_QUEUE, async (job) => this.memory.learn(String(job.data.runId)), {
      connection: connection(),
      concurrency: 2,
    });
    this.memoryWorker.on("failed", (job, error) =>
      this.logger.warn({ runId: job?.data.runId, err: error }, "Learning from a run failed"),
    );
    this.worker = new Worker(RUNS_QUEUE, async (job) => this.process(String(job.data.runId)), {
      connection: connection(),
      concurrency: this.config.WORKER_CONCURRENCY,
      // Long model calls and desktop actions: renew the job lock well within its lifetime.
      lockDuration: 120_000,
    });
    this.worker.on("failed", (job, error) =>
      this.logger.warn({ runId: job?.data.runId, err: error }, "Run job failed"),
    );
    this.sweeper = new Sweeper(
      this.prisma,
      this.redis,
      this.store,
      this.queue,
      this.logger,
      {
        approvalTtlMs: this.config.APPROVAL_TTL_HOURS * 3_600_000,
        eventRetentionMs: this.config.EVENT_RETENTION_DAYS * 86_400_000,
      },
      this.config.MEMORY_ENABLED ? this.memoryQueue : undefined,
    );
    this.sweeper.start();
  }

  /**
   * Runs one job: take the run's lock, then a workspace slot. If the
   * workspace is at its limit the run stays QUEUED and is retried shortly.
   */
  async process(runId: string): Promise<void> {
    const run = await this.prisma.run.findUnique({ where: { id: runId }, select: { workspaceId: true, status: true } });
    if (!run || isTerminalRunStatus(run.status)) return;
    const lock = await acquireRunLock(this.redis, runId);
    if (!lock) return;
    let slot: Awaited<ReturnType<typeof acquireWorkspaceSlot>> = null;
    try {
      slot = await acquireWorkspaceSlot(this.redis, run.workspaceId, runId, this.config.WORKSPACE_MAX_ACTIVE_RUNS);
      if (!slot) {
        await this.queue?.add(
          "run",
          { runId },
          { jobId: `${runId}-wait-${Date.now()}`, delay: 5_000, removeOnComplete: true, removeOnFail: 100 },
        );
        return;
      }
      await this.engine.execute(runId);
    } finally {
      await slot?.release();
      await lock.release();
    }
    await this.afterRun(runId);
  }

  private async afterRun(runId: string): Promise<void> {
    if (!this.config.MEMORY_ENABLED || !this.memoryQueue) return;
    const run = await this.prisma.run.findUnique({
      where: { id: runId },
      select: { status: true, memoryProcessedAt: true, createdById: true },
    });
    if (run && isTerminalRunStatus(run.status) && !run.memoryProcessedAt && run.createdById) {
      await enqueueLearning(this.memoryQueue, runId).catch((error: unknown) =>
        this.logger.warn({ err: error, runId }, "Couldn't queue learning; the sweeper will retry"),
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.sweeper?.stop();
    await this.worker?.close();
    await this.memoryWorker?.close();
    await this.queue?.close();
    await this.memoryQueue?.close();
    await Promise.all(this.connections.map((c) => c.quit().catch(() => c.disconnect())));
  }
}

@Module({
  imports: [ModelsModule],
  providers: [
    {
      provide: CAPABILITIES,
      inject: [WORKER_CONFIG, DECISION_MODEL, PrismaService, WEB_SEARCH],
      useFactory: (
        config: WorkerEnv,
        decision: DecisionModel | null,
        prisma: PrismaService,
        webSearch: WebSearch | null,
      ) => {
        const allowLocal = config.WORKER_LOCAL_EXECUTION
          ? config.WORKER_LOCAL_EXECUTION === "true"
          : config.NODE_ENV !== "production";
        const remote = { prisma, allowLocal, actionTimeoutMs: 120_000 };
        const readDiff = async (path: string, context: Parameters<typeof dispatchToRunner>[4]) => {
          if (await onlineRunner(prisma, context.workspaceId, "CLAUDE_CODE")) {
            const raw = await dispatchToRunner(remote, "CLAUDE_CODE", "git_diff", { path }, context);
            const parsed = JSON.parse(raw) as { diff?: string; untracked?: string };
            return { diff: parsed.diff ?? "", untracked: parsed.untracked ?? "" };
          }
          return null;
        };
        const claudeCode = createClaudeCodeCapability({
          bin: config.CLAUDE_CODE_BIN,
          roots: parseRoots(config.CLAUDE_CODE_ROOTS),
          timeoutMs: config.CLAUDE_CODE_TIMEOUT_SECONDS * 1000,
          model: config.CLAUDE_CODE_MODEL,
          allowedTools: (config.CLAUDE_CODE_ALLOWED_TOOLS ?? "")
            .split(",")
            .map((tool) => tool.trim())
            .filter(Boolean),
          anthropicApiKey: config.ANTHROPIC_API_KEY,
          decision,
          readDiff: async (path, context) => {
            const remoteDiff = await readDiff(path, context);
            if (remoteDiff) return remoteDiff;
            return localDiff(path, context);
          },
        });
        const localDiff = createClaudeCodeLocalDiff(parseRoots(config.CLAUDE_CODE_ROOTS));
        const google = createGoogleClient({
          prisma,
          encryptionKey: config.ENCRYPTION_KEY,
          clientId: config.GOOGLE_CLIENT_ID,
          clientSecret: config.GOOGLE_CLIENT_SECRET,
          tokenUrl: config.GOOGLE_TOKEN_URL,
          apiUrl: config.GOOGLE_API_URL,
        });
        return new CapabilityRegistry([
          generalCapability,
          runnerAware(desktopCapability as typeof desktopCapability & { id: "DESKTOP" }, remote),
          createGitHubCapability({
            prisma,
            encryptionKey: config.ENCRYPTION_KEY,
            apiUrl: config.GITHUB_API_URL,
            decision,
          }),
          runnerAware(
            claudeCode as typeof claudeCode & { id: "CLAUDE_CODE" },
            {
              ...remote,
              actionTimeoutMs: config.CLAUDE_CODE_TIMEOUT_SECONDS * 1000,
            },
            ["review_changes"],
          ),
          createCalendarCapability(google),
          createGmailCapability(google, {
            readResume: createResumeReader({ prisma, encryptionKey: config.ENCRYPTION_KEY }).tool(
              "Write without it: use the person's name and email given above, and leave out what you don't know.",
            ),
          }),
          createBrowserCapability({
            prisma,
            encryptionKey: config.ENCRYPTION_KEY,
            remote: { ...remote, actionTimeoutMs: 180_000 },
            // The browser opens lazily, on the first page a run opens.
            local: allowLocal
              ? new PlaywrightEngine({ mode: config.BROWSER_MODE, profileDir: config.BROWSER_PROFILE_DIR })
              : null,
            search: webSearch,
            limits: { maxSteps: config.RUN_MAX_STEPS_BROWSER, maxTokens: config.RUN_MAX_TOKENS_BROWSER },
            localUnavailable: localBrowserUnavailable,
          }),
        ]);
      },
    },
    RunsProcessor,
    {
      provide: RUNTIME_INFO,
      inject: [WORKER_CONFIG, CAPABILITIES, PROVIDER_HEALTH],
      useFactory: (config: WorkerEnv, registry: CapabilityRegistry, health: ProviderHealth): RuntimeInfo => {
        let cached: { at: number; value: WorkerRuntime } | undefined;
        return async () => {
          const providers = { openaiStatus: health.get("openai"), typesafeStatus: health.get("typesafe") };
          if (cached && Date.now() - cached.at < 60_000) return { ...cached.value, ...providers };
          const capabilities: string[] = [];
          for (const capability of registry.all()) {
            // GitHub depends on each workspace's connection; report it when the worker can decrypt tokens.
            const ok =
              capability.id === "GITHUB"
                ? Boolean(config.ENCRYPTION_KEY)
                : capability.id === "CALENDAR" || capability.id === "EMAIL"
                  ? Boolean(config.ENCRYPTION_KEY && config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET)
                  : (await capability.unavailableReason({ workspaceId: "" }).catch(() => "error")) === null;
            if (ok) capabilities.push(capability.id);
          }
          const value = {
            openai: Boolean(config.OPENAI_API_KEY),
            typesafe: Boolean(config.TYPESAFE_API_KEY),
            capabilities,
          };
          cached = { at: Date.now(), value };
          return value;
        };
      },
    },
  ],
  exports: [RUNTIME_INFO],
})
export class RunsModule {}
