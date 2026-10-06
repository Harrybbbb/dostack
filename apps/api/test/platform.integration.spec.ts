import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import {
  agentSchema,
  apiErrorSchema,
  auditListSchema,
  devEmailListSchema,
  integrationListSchema,
  integrationSchema,
  meSchema,
  runtimeSummarySchema,
  workerHeartbeatKey,
  workspaceSchema,
} from "@agentos/contracts";
import { decryptSecret } from "@agentos/db";
import { type INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaService } from "../src/infrastructure/database/prisma.service";
import { RedisService } from "../src/infrastructure/redis/redis.service";
import {
  createIntegrationApp,
  integrationEnabled,
  resetDatabase,
  signUp,
  type TestUser,
  WEB_ORIGIN,
} from "./support/integration-app";

const GOOD_TOKEN = "github_pat_goodtoken1234567890";

describe.runIf(integrationEnabled)("integrations, email, audit, runtime, limits", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let github: Server;

  beforeAll(async () => {
    // A stand-in for api.github.com: /user answers only for the good token.
    github = createServer((req, res) => {
      const ok = req.url === "/user" && req.headers.authorization === `Bearer ${GOOD_TOKEN}`;
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify(ok ? { login: "octocat" } : { message: "Bad credentials" }));
    });
    await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
    const port = (github.address() as AddressInfo).port;
    ({ app, prisma } = await createIntegrationApp({
      env: { GITHUB_API_URL: `http://127.0.0.1:${port}`, RUN_CREATE_LIMIT_PER_MINUTE: "3" },
    }));
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await app?.close();
    github?.close();
  });
  beforeEach(() => resetDatabase(prisma));

  async function workspaceFor(user: TestUser) {
    return workspaceSchema.parse((await user.browser.post("/v1/workspaces").send({ name: "Team" }).expect(201)).body);
  }

  async function mailbox() {
    return devEmailListSchema.parse((await request(app.getHttpServer()).get("/v1/dev/mailbox").expect(200)).body).items;
  }

  /** Follows a link from an email against the test app (links point at the web origin, which proxies /v1). */
  function pathOf(text: string, marker: string): string {
    const url = text.split(/\s+/).find((word) => word.startsWith(WEB_ORIGIN) && word.includes(marker));
    if (!url) throw new Error(`No ${marker} link in: ${text}`);
    return url.replace(WEB_ORIGIN, "");
  }

  describe("GitHub integration", () => {
    it("verifies the token with GitHub, stores it encrypted, and never returns it", async () => {
      const owner = await signUp(app);
      const ws = await workspaceFor(owner);
      const base = `/v1/workspaces/${ws.id}/integrations`;

      const rejected = await owner.browser
        .put(`${base}/github`)
        .send({ token: "github_pat_wrongtoken1234567890" })
        .expect(422);
      expect(apiErrorSchema.parse(rejected.body).error.code).toBe("GITHUB_TOKEN_REJECTED");
      await owner.browser.put(`${base}/github`).send({ token: "not-a-token" }).expect(422);

      const connected = integrationSchema.parse(
        (await owner.browser.put(`${base}/github`).send({ token: GOOD_TOKEN }).expect(200)).body,
      );
      expect(connected).toMatchObject({
        provider: "GITHUB",
        status: "CONNECTED",
        accountLogin: "octocat",
        tokenHint: "…7890",
      });
      expect(JSON.stringify(connected)).not.toContain(GOOD_TOKEN);

      const row = await prisma.integration.findFirstOrThrow({ where: { workspaceId: ws.id } });
      expect(row.encryptedToken).not.toContain("goodtoken");
      expect(decryptSecret(row.encryptedToken, process.env.ENCRYPTION_KEY!)).toBe(GOOD_TOKEN);

      const checked = integrationSchema.parse((await owner.browser.post(`${base}/github/check`).expect(200)).body);
      expect(checked.status).toBe("CONNECTED");

      const list = integrationListSchema.parse((await owner.browser.get(base).expect(200)).body);
      expect(list.items).toHaveLength(1);
      await owner.browser.delete(`${base}/github`).expect(204);
      expect(integrationListSchema.parse((await owner.browser.get(base).expect(200)).body).items).toEqual([]);
    });

    it("lets members see integrations but only owners and admins change them", async () => {
      const owner = await signUp(app);
      const member = await signUp(app);
      const ws = await workspaceFor(owner);
      await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);
      await member.browser.get(`/v1/workspaces/${ws.id}/integrations`).expect(200);
      const denied = await member.browser
        .put(`/v1/workspaces/${ws.id}/integrations/github`)
        .send({ token: GOOD_TOKEN })
        .expect(403);
      expect(apiErrorSchema.parse(denied.body).error.code).toBe("INSUFFICIENT_ROLE");
    });
  });

  describe("email", () => {
    it("sends no verification email and has no verification or invitation routes", async () => {
      const owner = await signUp(app, "Owner");
      const ws = await workspaceFor(owner);
      expect((await mailbox()).filter((m) => m.to === owner.email)).toEqual([]);
      expect(meSchema.parse((await owner.browser.get("/v1/me").expect(200)).body)).not.toHaveProperty("emailVerified");

      const resend = await owner.browser.post("/v1/auth/send-verification-email").send({ email: owner.email });
      expect(resend.status).toBe(404);
      await owner.browser.get(`/v1/workspaces/${ws.id}/invitations`).expect(404);
      await owner.browser.post(`/v1/workspaces/${ws.id}/invitations`).send({ email: "x@example.com" }).expect(404);
      await owner.browser.get("/v1/me/invitations").expect(404);
    });

    it("adds only existing accounts as members, without sending email", async () => {
      const owner = await signUp(app);
      const ws = await workspaceFor(owner);
      const missing = await owner.browser
        .post(`/v1/workspaces/${ws.id}/members`)
        .send({ email: "nobody@example.com" })
        .expect(422);
      expect(apiErrorSchema.parse(missing.body).error.code).toBe("USER_NOT_FOUND");
      expect(await mailbox()).toEqual([]);
    });

    it("resets a forgotten password through the emailed link and signs out other sessions", async () => {
      const user = await signUp(app);
      const anon = request.agent(app.getHttpServer()).set("Origin", WEB_ORIGIN);
      await anon
        .post("/v1/auth/request-password-reset")
        .send({ email: user.email, redirectTo: `${WEB_ORIGIN}/reset-password` })
        .expect(200);
      const email = (await mailbox()).find((m) => m.subject === "Reset your DoStack password");
      const redirect = await anon.get(pathOf(email!.text, "/reset-password/")).expect(302);
      const token = new URL(redirect.headers.location as string).searchParams.get("token");
      expect(token).toBeTruthy();

      await anon.post("/v1/auth/reset-password").send({ token, newPassword: "a-brand-new-password" }).expect(200);
      await user.browser.get("/v1/me").expect(401); // existing sessions revoked
      await anon
        .post("/v1/auth/sign-in/email")
        .send({ email: user.email, password: "a-brand-new-password" })
        .expect(200);
    });
  });

  describe("audit log, runtime, and limits", () => {
    it("records who did what, visible to owners and admins only", async () => {
      const owner = await signUp(app);
      const member = await signUp(app);
      const ws = await workspaceFor(owner);
      await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);
      const agent = agentSchema.parse(
        (await owner.browser.post(`/v1/workspaces/${ws.id}/agents`).send({ name: "A", description: "B" }).expect(201))
          .body,
      );
      await owner.browser.post(`/v1/workspaces/${ws.id}/agents/${agent.id}/runs`).send({ objective: "Go" }).expect(201);

      const log = auditListSchema.parse((await owner.browser.get(`/v1/workspaces/${ws.id}/audit`).expect(200)).body);
      expect(log.items.map((e) => e.action)).toEqual([
        "run.created",
        "agent.created",
        "member.added",
        "workspace.created",
      ]);
      expect(log.items[1]).toMatchObject({ actor: { id: owner.id }, targetType: "agent", targetId: agent.id });
      await member.browser.get(`/v1/workspaces/${ws.id}/audit`).expect(403);
    });

    it("has no workspace usage summary", async () => {
      const owner = await signUp(app);
      const ws = await workspaceFor(owner);
      await owner.browser.get(`/v1/workspaces/${ws.id}/usage`).expect(404);
    });

    it("limits how fast one person can start runs", async () => {
      const owner = await signUp(app);
      const ws = await workspaceFor(owner);
      const agent = agentSchema.parse(
        (await owner.browser.post(`/v1/workspaces/${ws.id}/agents`).send({ name: "A", description: "B" }).expect(201))
          .body,
      );
      const start = () =>
        owner.browser.post(`/v1/workspaces/${ws.id}/agents/${agent.id}/runs`).send({ objective: "x" });
      for (let i = 0; i < 3; i++) await start().expect(201);
      const limited = await start().expect(429);
      expect(apiErrorSchema.parse(limited.body).error.code).toBe("RATE_LIMITED");
    });

    it("reports worker runtime from heartbeats", async () => {
      const user = await signUp(app);
      const redis = app.get(RedisService);
      const key = workerHeartbeatKey(`test-runtime-${process.pid}`);
      await redis.client.set(
        key,
        JSON.stringify({
          workerId: "w",
          hostname: "h",
          pid: 1,
          version: "0",
          startedAt: new Date().toISOString(),
          lastSeenAt: new Date().toISOString(),
          runtime: { openai: true, typesafe: false, capabilities: ["GENERAL", "DESKTOP"] },
        }),
        "EX",
        30,
      );
      try {
        const runtime = runtimeSummarySchema.parse((await user.browser.get("/v1/runtime").expect(200)).body);
        expect(runtime.workers).toBeGreaterThanOrEqual(1);
        expect(runtime.openai).toBe(true);
        expect(runtime.capabilities).toEqual(expect.arrayContaining(["GENERAL", "DESKTOP"]));
      } finally {
        await redis.client.del(key);
      }
      await request(app.getHttpServer()).get("/v1/runtime").expect(401);
    });
  });
});
