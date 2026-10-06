import { CLI_CLIENT_ID, meSchema, sessionListSchema, workspaceListSchema } from "@agentos/contracts";
import { type INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaService } from "../src/infrastructure/database/prisma.service";
import { createIntegrationApp, integrationEnabled, resetDatabase, signUp } from "./support/integration-app";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

describe.runIf(integrationEnabled)("auth against real PostgreSQL", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app, prisma } = await createIntegrationApp());
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await app?.close();
  });
  beforeEach(() => resetDatabase(prisma));

  it("signs up, creates a personal workspace, and identifies the user via cookie", async () => {
    const user = await signUp(app, "Ada Lovelace");
    const me = meSchema.parse((await user.browser.get("/v1/me").expect(200)).body);
    expect(me).toMatchObject({ id: user.id, email: user.email, displayName: "Ada Lovelace" });

    const workspaces = workspaceListSchema.parse((await user.browser.get("/v1/workspaces").expect(200)).body);
    expect(workspaces.items).toHaveLength(1);
    expect(workspaces.items[0]).toMatchObject({ name: "Ada's workspace", role: "OWNER" });
  });

  it("does not leak session tokens through the auth API", async () => {
    const user = await signUp(app);
    await user.browser.get("/v1/auth/list-sessions").expect(404);
    await user.browser.post("/v1/auth/revoke-session").send({ token: "x" }).expect(404);
  });

  it("rejects bad credentials and bogus bearer tokens", async () => {
    const user = await signUp(app);
    await http()
      .post("/v1/auth/sign-in/email")
      .set("Origin", "http://localhost:3000")
      .send({ email: user.email, password: "wrong-password-123" })
      .expect(401);
    await http().get("/v1/me").set("Authorization", "Bearer not-a-real-token").expect(401);
  });

  describe("CSRF: cookie-authenticated writes require the web origin", () => {
    it("blocks forged origins on Better Auth routes", async () => {
      const user = await signUp(app);
      await http()
        .post("/v1/auth/sign-out")
        .set("Cookie", user.cookie)
        .set("Origin", "https://evil.example")
        .send({})
        .expect(403);
      await user.browser.get("/v1/me").expect(200);
    });

    it("blocks forged or missing origins on API routes", async () => {
      const user = await signUp(app);
      const forged = await http()
        .post("/v1/workspaces")
        .set("Cookie", user.cookie)
        .set("Origin", "https://evil.example")
        .send({ name: "Pwned" })
        .expect(403);
      expect(forged.body.error.code).toBe("INVALID_ORIGIN");
      await http().post("/v1/workspaces").set("Cookie", user.cookie).send({ name: "Pwned" }).expect(403);
      // Reads are not state-changing, and bearer-token clients (the CLI) send no cookies.
      await http().get("/v1/workspaces").set("Cookie", user.cookie).expect(200);
    });
  });

  describe("CLI device authorization", () => {
    async function startDeviceFlow() {
      const res = await http()
        .post("/v1/auth/device/code")
        .set("User-Agent", "agentos-cli/0.0.0")
        .send({ client_id: CLI_CLIENT_ID })
        .expect(200);
      return res.body as { device_code: string; user_code: string; verification_uri: string; interval: number };
    }

    const poll = (deviceCode: string) =>
      http()
        .post("/v1/auth/device/token")
        .set("User-Agent", "agentos-cli/0.0.0")
        .send({ grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: CLI_CLIENT_ID });

    it("issues a bearer token that identifies the same user and workspaces as the web session", async () => {
      const user = await signUp(app);
      const start = await startDeviceFlow();
      expect(start.verification_uri).toBe("http://localhost:3000/device");

      expect((await poll(start.device_code).expect(400)).body.error).toBe("authorization_pending");
      // Polling faster than the advertised interval is rejected (RFC 8628 §3.5).
      expect((await poll(start.device_code).expect(400)).body.error).toBe("slow_down");
      // Simulate the client waiting out the interval.
      await prisma.deviceCode.update({ where: { deviceCode: start.device_code }, data: { lastPolledAt: null } });

      await user.browser.get(`/v1/auth/device?user_code=${start.user_code}`).expect(200);
      await user.browser.post("/v1/auth/device/approve").send({ userCode: start.user_code }).expect(200);

      const token = (await poll(start.device_code).expect(200)).body as { access_token: string; token_type: string };
      expect(token.token_type).toBe("Bearer");

      const cli = (path: string) => http().get(path).set("Authorization", `Bearer ${token.access_token}`);
      expect((await cli("/v1/me").expect(200)).body.id).toBe(user.id);
      const viaCli = workspaceListSchema.parse((await cli("/v1/workspaces").expect(200)).body);
      const viaWeb = workspaceListSchema.parse((await user.browser.get("/v1/workspaces").expect(200)).body);
      expect(viaCli).toEqual(viaWeb);

      // The device code is single use.
      await poll(start.device_code).expect(400);
    });

    it("rejects unknown clients", async () => {
      const res = await http().post("/v1/auth/device/code").send({ client_id: "someone-else" }).expect(400);
      expect(res.body.error).toBe("invalid_client");
    });

    it("reports a denied request as access_denied", async () => {
      const user = await signUp(app);
      const start = await startDeviceFlow();
      await user.browser.get(`/v1/auth/device?user_code=${start.user_code}`).expect(200);
      await user.browser.post("/v1/auth/device/deny").send({ userCode: start.user_code }).expect(200);
      expect((await poll(start.device_code).expect(400)).body.error).toBe("access_denied");
    });

    it("revokes a CLI token via sign-out and via the sessions API", async () => {
      const user = await signUp(app);

      async function cliToken(): Promise<string> {
        const start = await startDeviceFlow();
        await user.browser.get(`/v1/auth/device?user_code=${start.user_code}`).expect(200);
        await user.browser.post("/v1/auth/device/approve").send({ userCode: start.user_code }).expect(200);
        return (await poll(start.device_code).expect(200)).body.access_token as string;
      }

      // 1. `dostack auth logout` signs out with its bearer token.
      const first = await cliToken();
      await http().post("/v1/auth/sign-out").set("Authorization", `Bearer ${first}`).send({}).expect(200);
      await http().get("/v1/me").set("Authorization", `Bearer ${first}`).expect(401);

      // 2. Revoking from the web (lost laptop) by session id, without ever seeing the token.
      const second = await cliToken();
      const sessions = sessionListSchema.parse((await user.browser.get("/v1/me/sessions").expect(200)).body);
      expect(JSON.stringify(sessions)).not.toContain(second);
      const cliSession = sessions.items.find((s) => s.client === "cli");
      expect(cliSession).toBeDefined();
      expect(sessions.items.find((s) => s.current)?.client).not.toBe("cli");

      await user.browser.delete(`/v1/me/sessions/${cliSession!.id}`).expect(204);
      await http().get("/v1/me").set("Authorization", `Bearer ${second}`).expect(401);
      await user.browser.get("/v1/me").expect(200);
    });

    it("cannot revoke another user's session", async () => {
      const alice = await signUp(app);
      const bob = await signUp(app);
      const bobSessions = sessionListSchema.parse((await bob.browser.get("/v1/me/sessions").expect(200)).body);
      await alice.browser.delete(`/v1/me/sessions/${bobSessions.items[0]!.id}`).expect(404);
      await bob.browser.get("/v1/me").expect(200);
    });
  });
});
