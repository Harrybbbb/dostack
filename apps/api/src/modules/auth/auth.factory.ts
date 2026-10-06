import { CLI_CLIENT_ID } from "@agentos/contracts";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { bearer } from "better-auth/plugins/bearer";
import { deviceAuthorization } from "better-auth/plugins/device-authorization";
import { type ApiEnv } from "../../config/env.schema";
import { type PrismaService } from "../../infrastructure/database/prisma.service";

export const AUTH_BASE_PATH = "/v1/auth";

export interface CreateAuthOptions {
  prisma: PrismaService;
  env: Pick<ApiEnv, "BETTER_AUTH_SECRET" | "WEB_BASE_URL" | "AUTH_RATE_LIMIT_ENABLED">;
  /** Called after a user signs up. Failures are logged by the caller, not surfaced to the user. */
  onUserCreated: (user: { id: string; name: string }) => Promise<void>;
  /** Sends transactional email (password reset). */
  sendEmail: (email: { to: string; subject: string; text: string }) => Promise<void>;
  /** Shared rate-limit counters (Redis), so limits hold across API processes. */
  rateLimitStorage?: {
    consume: (
      key: string,
      rule: { window: number; max: number },
    ) => Promise<{ allowed: boolean; retryAfter: number | null }>;
  };
}

/**
 * Better Auth configuration. Better Auth owns identity (users, sessions,
 * credentials, device codes); DoStack owns tenancy and authorization.
 */
export function createAuth({ prisma, env, onUserCreated, sendEmail, rateLimitStorage }: CreateAuthOptions) {
  return betterAuth({
    appName: "DoStack",
    baseURL: env.WEB_BASE_URL,
    basePath: AUTH_BASE_PATH,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.WEB_BASE_URL],
    database: prismaAdapter(prisma, { provider: "postgresql" }),
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      // DoStack doesn't verify email addresses (no verification emails or routes).
      requireEmailVerification: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, url }) => {
        await sendEmail({
          to: user.email,
          subject: "Reset your DoStack password",
          text: `Someone asked to reset the password for ${user.email}.\n\nChoose a new password: ${url}\n\nThe link works for one hour. If this wasn't you, ignore this email.`,
        });
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days, renewed on use
      updateAge: 60 * 60 * 24, // extend at most once a day
      // Sessions are looked up in the database on every request so revocation
      // (sign-out, revoking a CLI token) takes effect immediately.
      cookieCache: { enabled: false },
    },
    rateLimit: {
      enabled: env.AUTH_RATE_LIMIT_ENABLED,
      window: 60,
      max: 100,
      ...(rateLimitStorage && { customStorage: rateLimitStorage }),
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
        "/device/code": { window: 60, max: 10 },
        "/request-password-reset": { window: 300, max: 3 },
      },
    },
    // These routes expose or require raw session tokens in the browser.
    // Session listing and revocation go through /v1/me/sessions (by id) instead.
    // Email verification is not part of DoStack.
    disabledPaths: [
      "/list-sessions",
      "/revoke-session",
      "/revoke-sessions",
      "/revoke-other-sessions",
      "/send-verification-email",
      "/verify-email",
    ],
    advanced: {
      // Explicit: Better Auth otherwise skips origin/CSRF checks when NODE_ENV=test,
      // which would leave the production behaviour untested.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      cookiePrefix: "agentos",
      // bootstrap.ts rewrites this header to the single client IP resolved
      // through TRUSTED_PROXIES; never trust a raw client-supplied chain.
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
      database: { generateId: "uuid" },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await onUserCreated({ id: user.id, name: user.name });
          },
        },
      },
    },
    plugins: [
      bearer(),
      deviceAuthorization({
        verificationUri: `${env.WEB_BASE_URL}/device`,
        expiresIn: "10m",
        interval: "5s",
        validateClient: (clientId) => clientId === CLI_CLIENT_ID,
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
