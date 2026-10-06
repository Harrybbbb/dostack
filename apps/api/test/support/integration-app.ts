import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/bootstrap";
import { loadDotEnv } from "../../src/config/load-env";
import { PrismaService } from "../../src/infrastructure/database/prisma.service";
import { testDatabaseUrl } from "./test-database";

export const WEB_ORIGIN = "http://localhost:3000";
export const integrationEnabled = process.env.AGENTOS_INTEGRATION === "1";

/** Boots the full API against the real database and Redis from .env / CI. */
export async function createIntegrationApp(
  options: { rateLimit?: boolean; env?: Record<string, string> } = {},
): Promise<{ app: INestApplication; prisma: PrismaService }> {
  loadDotEnv();
  Object.assign(process.env, {
    DATABASE_URL: testDatabaseUrl(),
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    WEB_BASE_URL: WEB_ORIGIN,
    AUTH_RATE_LIMIT_ENABLED: options.rateLimit ? "true" : "false",
    MAIL_TRANSPORT: "dev",
    ...options.env,
  });
  process.env.BETTER_AUTH_SECRET ??= "integration-test-secret".padEnd(40, "x");
  process.env.ENCRYPTION_KEY ??= "integration-test-encryption-key".padEnd(40, "x");
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  // Tests connect over loopback, standing in for a trusted reverse proxy.
  configureApp(app, { WEB_BASE_URL: WEB_ORIGIN, TRUSTED_PROXIES: ["loopback"] });
  await app.init();
  return { app, prisma: app.get(PrismaService) };
}

/** Deletes all tenant and auth data in the dedicated test database. */
export async function resetDatabase(prisma: PrismaService): Promise<void> {
  const db = (await prisma.$queryRawUnsafe<{ db: string }[]>("SELECT current_database() AS db"))[0]?.db ?? "";
  if (!db.endsWith("_test")) throw new Error(`Refusing to truncate non-test database "${db}"`);
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "runner_actions", "runners", "dev_emails", "audit_log", "integrations", "approval_requests", "run_events", "tasks", "runs", "agent_versions", "agents", "workspace_members", "workspaces", "device_codes", "sessions", "accounts", "verifications", "users" CASCADE',
  );
}

export interface TestUser {
  id: string;
  email: string;
  /** Raw `Cookie` header value, for crafting requests outside the agent (e.g. forged origins). */
  cookie: string;
  /** Cookie-carrying client, as the browser would be (requests send the web Origin). */
  browser: ReturnType<typeof request.agent>;
}

let counter = 0;

export async function signUp(app: INestApplication, name = "Test User", clientIp?: string): Promise<TestUser> {
  const email = `user${++counter}-${Date.now()}@example.com`;
  const browser = request.agent(app.getHttpServer()).set("Origin", WEB_ORIGIN);
  if (clientIp) browser.set("X-Forwarded-For", clientIp);
  const res = await browser
    .post("/v1/auth/sign-up/email")
    .send({ name, email, password: "correct-horse-battery" })
    .expect(200);
  const cookie = (res.headers["set-cookie"] as unknown as string[]).map((c) => c.split(";")[0]).join("; ");
  return { id: res.body.user.id as string, email, cookie, browser };
}
