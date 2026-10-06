import { z } from "zod";

const urlWithProtocol = (protocols: string[]) =>
  z
    .string()
    .url()
    .refine((value) => protocols.some((p) => value.startsWith(`${p}://`)), {
      message: `must use one of: ${protocols.join(", ")}`,
    });

export const apiEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: urlWithProtocol(["postgresql", "postgres"]),
    REDIS_URL: urlWithProtocol(["redis", "rediss"]),
    /**
     * Public origin of the web app. Browsers reach the API through the web
     * app's /v1 proxy, so this is also Better Auth's base URL and trusted origin.
     */
    WEB_BASE_URL: z.string().url().default("http://localhost:3000"),
    BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
    /**
     * Proxies allowed to report the client IP via X-Forwarded-For, as Express
     * `trust proxy` values (IPs, CIDRs, or loopback/linklocal/uniquelocal).
     * Default `loopback`: the Next.js server on the same host in development.
     */
    TRUSTED_PROXIES: z
      .string()
      .default("loopback")
      .transform((value) =>
        value
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      ),
    /** Encrypts stored credentials (e.g. GitHub tokens). At least 32 characters. */
    ENCRYPTION_KEY: z.string().min(32, "must be at least 32 characters"),
    /** `dev` stores outgoing email in the in-app dev mailbox; `console` logs that an email was sent. */
    MAIL_TRANSPORT: z.enum(["dev", "console"]).default("dev"),
    GITHUB_API_URL: z.string().url().default("https://api.github.com"),
    /**
     * Google Calendar and Gmail integrations (ADR 0013): an OAuth "Web application" client. Connecting is
     * unavailable while either is unset. The redirect URI must be registered on that client exactly.
     */
    GOOGLE_CLIENT_ID: z
      .string()
      .optional()
      .transform((value) => (value && value.trim() ? value.trim() : undefined)),
    GOOGLE_CLIENT_SECRET: z
      .string()
      .optional()
      .transform((value) => (value && value.trim() ? value.trim() : undefined)),
    /** Defaults to WEB_BASE_URL + /v1/integrations/google/callback (the web app proxies /v1 to the API). */
    GOOGLE_REDIRECT_URI: z.string().url().optional(),
    GOOGLE_AUTH_URL: z.string().url().default("https://accounts.google.com/o/oauth2/v2/auth"),
    GOOGLE_TOKEN_URL: z.string().url().default("https://oauth2.googleapis.com/token"),
    GOOGLE_USERINFO_URL: z.string().url().default("https://openidconnect.googleapis.com/v1/userinfo"),
    GOOGLE_REVOKE_URL: z.string().url().default("https://oauth2.googleapis.com/revoke"),
    RUN_CREATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(30),
    /** Speech recognition for voice commands (Deepgram). Voice is off while it is unset (ADR 0010). */
    DEEPGRAM_API_KEY: z
      .string()
      .optional()
      .transform((value) => (value && value.trim() ? value.trim() : undefined)),
    DEEPGRAM_MODEL: z.string().min(1).default("nova-3"),
    /** "multi" understands people mixing languages (e.g. English and Hindi) in one sentence. */
    DEEPGRAM_LANGUAGE: z.string().min(1).default("multi"),
    DEEPGRAM_URL: urlWithProtocol(["wss", "ws"]).default("wss://api.deepgram.com/v1/listen"),
    /** Longest single voice session; people start a new one after it. */
    VOICE_MAX_SESSION_SECONDS: z.coerce.number().int().min(30).max(7_200).default(900),
    AUTH_RATE_LIMIT_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && env.BETTER_AUTH_SECRET.startsWith("replace-with")) {
      ctx.addIssue({ code: "custom", path: ["BETTER_AUTH_SECRET"], message: "is still the example placeholder" });
    }
    if (env.NODE_ENV === "production" && env.ENCRYPTION_KEY.startsWith("replace-with")) {
      ctx.addIssue({ code: "custom", path: ["ENCRYPTION_KEY"], message: "is still the example placeholder" });
    }
    if (env.NODE_ENV === "production" && env.MAIL_TRANSPORT === "dev") {
      ctx.addIssue({ code: "custom", path: ["MAIL_TRANSPORT"], message: "cannot be the dev mailbox in production" });
    }
    if (env.NODE_ENV === "production" && !env.AUTH_RATE_LIMIT_ENABLED) {
      ctx.addIssue({ code: "custom", path: ["AUTH_RATE_LIMIT_ENABLED"], message: "cannot be disabled in production" });
    }
  });

export type ApiEnv = z.infer<typeof apiEnvSchema>;

export class InvalidConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid API configuration:\n  - ${issues.join("\n  - ")}`);
    this.name = "InvalidConfigError";
  }
}

/**
 * Validates environment variables. Error messages name the variable and the
 * problem but never echo values, which may contain credentials.
 */
export function parseApiEnv(env: NodeJS.ProcessEnv): ApiEnv {
  const result = apiEnvSchema.safeParse(env);
  if (!result.success) {
    throw new InvalidConfigError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}
