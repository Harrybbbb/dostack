import { sessionListSchema } from "@agentos/contracts";
import { type INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type PrismaService } from "../src/infrastructure/database/prisma.service";
import { createIntegrationApp, integrationEnabled, resetDatabase, signUp, WEB_ORIGIN } from "./support/integration-app";

/**
 * Rate limiting must key on the real client IP. Without it, Better Auth falls
 * back to one shared bucket per path and one abuser locks everyone out.
 */
describe.runIf(integrationEnabled)("client IP resolution and auth rate limiting", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma } = await createIntegrationApp({ rateLimit: true }));
    await resetDatabase(prisma);
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await app?.close();
  });

  const badSignIn = (ip: string) =>
    request(app.getHttpServer())
      .post("/v1/auth/sign-in/email")
      .set("Origin", WEB_ORIGIN)
      .set("X-Forwarded-For", ip)
      .send({ email: "nobody@example.com", password: "wrong-password-123" });

  it("throttles one client without affecting others", async () => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await badSignIn("198.51.100.1")).status);
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses[5]).toBe(429);

    expect((await badSignIn("198.51.100.2")).status).toBe(401);
  });

  it("records the resolved client IP on sessions", async () => {
    const user = await signUp(app, "Ip Tester", "203.0.113.42");
    const sessions = sessionListSchema.parse((await user.browser.get("/v1/me/sessions").expect(200)).body);
    expect(sessions.items[0]?.ipAddress).toBe("203.0.113.42");
  });

  it("uses the last hop of a forwarded chain, not a client-supplied first entry", async () => {
    const user = await signUp(app, "Chain Tester", "6.6.6.6, 203.0.113.50");
    const sessions = sessionListSchema.parse((await user.browser.get("/v1/me/sessions").expect(200)).body);
    expect(sessions.items[0]?.ipAddress).toBe("203.0.113.50");
  });
});
