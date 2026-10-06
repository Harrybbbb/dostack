import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { z } from "zod";

const optionalSecret = z
  .string()
  .optional()
  .transform((value) => (value && value.trim() ? value.trim() : undefined));
const positiveInt = (fallback: number, max: number) => z.coerce.number().int().min(1).max(max).default(fallback);

export const workerEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  REDIS_URL: z
    .string()
    .url()
    .refine((v) => v.startsWith("redis://") || v.startsWith("rediss://"), {
      message: "must use redis:// or rediss://",
    }),
  DATABASE_URL: z
    .string()
    .url()
    .refine((v) => v.startsWith("postgresql://") || v.startsWith("postgres://"), {
      message: "must use postgresql:// or postgres://",
    }),
  /** OpenAI: generation and tool use. Runs fail with a clear message while it is unset (ADR 0005). */
  OPENAI_API_KEY: optionalSecret,
  OPENAI_MODEL: z.string().min(1).default("gpt-5"),
  /**
   * How hard reasoning models (gpt-5*, o*) think before answering. Lower is much faster; agent
   * steps rarely need more than "low". "default" sends nothing (the provider's own default).
   */
  OPENAI_REASONING_EFFORT: z.enum(["default", "none", "minimal", "low", "medium", "high"]).default("low"),
  /**
   * The model for desktop steps (open apps, files and folders, notes, reminders): routine actions where a
   * fast non-reasoning model is about twice as quick end to end as a reasoning one (ADR 0011). Defaults to
   * gpt-4.1 with OpenAI itself, and to OPENAI_MODEL with a custom OPENAI_BASE_URL. Set it to the same value
   * as OPENAI_MODEL to use one model everywhere.
   */
  OPENAI_ACTION_MODEL: z.string().min(1).optional(),
  /** Optional OpenAI-compatible endpoint (e.g. a proxy). */
  OPENAI_BASE_URL: z.string().url().optional(),
  /** TypeSafe System One ("jev"): structured decisions. Routing falls back to OpenAI while it is unset. */
  TYPESAFE_API_KEY: optionalSecret,
  TYPESAFE_MODEL: z.string().min(1).default("jev-latest"),
  TYPESAFE_BASE_URL: z.string().url().default("https://api.typesafe.ai"),
  /**
   * Agents remember what each person tells them (favourites, standing instructions) and what they did
   * for them, and use it in later runs (ADR 0010). Internal: never shown in the app.
   */
  MEMORY_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  /** Embedding model for ranking memories; "none" ranks by matching words instead. */
  MEMORY_EMBEDDING_MODEL: z.string().min(1).default("text-embedding-3-small"),
  /** Runs executed in parallel by this worker. */
  WORKER_CONCURRENCY: positiveInt(2, 32),
  /** Wall-clock limit for the active part of a run (time waiting for approval doesn't count). */
  RUN_TIMEOUT_SECONDS: positiveInt(1_800, 86_400),
  /** Runs of one workspace that may execute at the same time (others wait in the queue). */
  WORKSPACE_MAX_ACTIVE_RUNS: positiveInt(3, 100),
  /** Steps of one run that may execute in parallel. */
  RUN_MAX_PARALLEL_TASKS: positiveInt(3, 16),
  /** Model turns per task before it is stopped, a guard against loops. */
  RUN_MAX_STEPS: positiveInt(40, 500),
  /** How long an approval may wait before the run times out. */
  APPROVAL_TTL_HOURS: positiveInt(24, 24 * 30),
  /** Decrypts stored integration tokens (same value as the API's). */
  ENCRYPTION_KEY: z.string().min(32, "must be at least 32 characters").optional(),
  GITHUB_API_URL: z.string().url().default("https://api.github.com"),
  /** Google Calendar / Gmail (ADR 0013): the worker refreshes access tokens with the OAuth client. */
  GOOGLE_CLIENT_ID: optionalSecret,
  GOOGLE_CLIENT_SECRET: optionalSecret,
  GOOGLE_TOKEN_URL: z.string().url().default("https://oauth2.googleapis.com/token"),
  /** Calendar (/calendar/v3) and Gmail (/gmail/v1) are both served from here. */
  GOOGLE_API_URL: z.string().url().default("https://www.googleapis.com"),
  /** Stop a run once it has used this many OpenAI tokens in total (a spend guard). */
  RUN_MAX_TOKENS: positiveInt(500_000, 50_000_000),
  /**
   * Browser steps (job applications) take one action per turn across many pages: their own, larger limits.
   * Near either limit the agent finishes the item in hand and reports what's left instead of failing.
   */
  RUN_MAX_TOKENS_BROWSER: positiveInt(2_000_000, 50_000_000),
  RUN_MAX_STEPS_BROWSER: positiveInt(150, 1_000),
  /** Active time (not counting waits for approval) of a run with a browser step. */
  RUN_TIMEOUT_SECONDS_BROWSER: positiveInt(7_200, 86_400),
  /** Verbose run events (tool output, Claude Code output) older than this are deleted. */
  EVENT_RETENTION_DAYS: positiveInt(90, 3_650),
  /**
   * Let the worker itself do desktop and Claude Code work when no runner is
   * online. Convenient when the worker runs on your own machine; turn it off
   * for hosted workers. Defaults to on outside production.
   */
  WORKER_LOCAL_EXECUTION: z.enum(["true", "false"]).optional(),
  /** Claude Code CLI used by the coding capability (DoStack never writes code itself). */
  CLAUDE_CODE_BIN: z.string().min(1).default("claude"),
  /** Comma-separated folders Claude Code may work in. Defaults to the home folder. */
  CLAUDE_CODE_ROOTS: z.string().optional(),
  /** Chrome profile for browser work (ADR 0014), so sign-ins persist; defaults to ~/.dostack/browser. */
  BROWSER_PROFILE_DIR: z.string().min(1).optional(),
  /**
   * Which Chrome browser work uses: `attach` your own (turn on remote debugging at chrome://inspect/#remote-debugging),
   * `window` a separate DoStack window, `auto` your own when it allows it, otherwise the window.
   */
  BROWSER_MODE: z.enum(["auto", "attach", "window"]).default("auto"),
  CLAUDE_CODE_TIMEOUT_SECONDS: positiveInt(1_200, 86_400),
  CLAUDE_CODE_MODEL: z.string().min(1).optional(),
  /** Extra tools Claude Code may use without asking, e.g. "Bash(npm test:*)" (comma-separated). */
  CLAUDE_CODE_ALLOWED_TOOLS: z.string().optional(),
  /** Passed only to Claude Code, for machines where subscription login isn't available. */
  ANTHROPIC_API_KEY: optionalSecret,
  /** Stable identity for this worker process. Defaults to host-pid-random. */
  WORKER_ID: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,128}$/)
    .default(() => `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export class InvalidConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid worker configuration:\n  - ${issues.join("\n  - ")}`);
    this.name = "InvalidConfigError";
  }
}

/** Validates env vars without echoing their values (they may hold credentials). */
export function parseWorkerEnv(env: NodeJS.ProcessEnv): WorkerEnv {
  const result = workerEnvSchema.safeParse(env);
  if (!result.success) {
    throw new InvalidConfigError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}
