import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import {
  googleAuthorizeResponseSchema,
  integrationListSchema,
  integrationSchema,
  workspaceSchema,
} from "@agentos/contracts";
import { decryptSecret } from "@agentos/db";
import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaService } from "../src/infrastructure/database/prisma.service";
import {
  createIntegrationApp,
  integrationEnabled,
  resetDatabase,
  signUp,
  type TestUser,
  WEB_ORIGIN,
} from "./support/integration-app";

const CALENDAR = "https://www.googleapis.com/auth/calendar.events";
const GMAIL_SCOPES = "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose";

describe.runIf(integrationEnabled)("Google Calendar and Gmail integrations (ADR 0013)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let google: Server;
  /** What the stand-in for Google grants on the next code exchange. */
  let grantedScope = `openid email ${CALENDAR}`;
  const exchanges: URLSearchParams[] = [];
  const revoked: string[] = [];
  let refreshOk = true;

  beforeAll(async () => {
    // A stand-in for Google's token, userinfo and revoke endpoints.
    google = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        const body = new URLSearchParams(raw);
        const reply = (status: number, json: unknown) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(json));
        };
        if (req.url === "/token" && body.get("grant_type") === "authorization_code") {
          exchanges.push(body);
          if (body.get("code") !== "good-code") return reply(400, { error: "invalid_grant" });
          return reply(200, {
            access_token: "access-1",
            expires_in: 3599,
            refresh_token: "refresh-secret-123456",
            scope: grantedScope,
          });
        }
        if (req.url === "/token" && body.get("grant_type") === "refresh_token") {
          return refreshOk
            ? reply(200, { access_token: "access-2", expires_in: 3599 })
            : reply(400, { error: "invalid_grant" });
        }
        if (req.url === "/userinfo") {
          return req.headers.authorization === "Bearer access-1"
            ? reply(200, { email: "harsh@example.com", email_verified: true })
            : reply(401, {});
        }
        if (req.url === "/revoke") {
          revoked.push(body.get("token") ?? "");
          return reply(200, {});
        }
        reply(404, {});
      });
    });
    await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
    ({ app, prisma } = await createIntegrationApp({
      env: {
        GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
        GOOGLE_CLIENT_SECRET: "client-secret",
        GOOGLE_TOKEN_URL: `${base}/token`,
        GOOGLE_USERINFO_URL: `${base}/userinfo`,
        GOOGLE_REVOKE_URL: `${base}/revoke`,
      },
    }));
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await app?.close();
    google?.close();
  });
  beforeEach(async () => {
    await resetDatabase(prisma);
    grantedScope = `openid email ${CALENDAR}`;
    exchanges.length = 0;
    revoked.length = 0;
    refreshOk = true;
  });

  async function workspaceFor(user: TestUser) {
    return workspaceSchema.parse((await user.browser.post("/v1/workspaces").send({ name: "Team" }).expect(201)).body);
  }

  /** Starts connecting and returns Google's consent URL. */
  async function authorize(user: TestUser, workspaceId: string, service = "google-calendar") {
    const res = await user.browser.post(`/v1/workspaces/${workspaceId}/integrations/${service}/authorize`).expect(200);
    return new URL(googleAuthorizeResponseSchema.parse(res.body).url);
  }

  /** Google sending the person back; returns where the API redirects them. */
  async function callback(user: TestUser, query: Record<string, string>) {
    const res = await user.browser.get(`/v1/integrations/google/callback?${new URLSearchParams(query)}`).expect(302);
    return new URL(res.headers.location!);
  }

  it("sends people to Google with PKCE, offline access and only this service's permissions", async () => {
    const owner = await signUp(app);
    const ws = await workspaceFor(owner);
    const url = await authorize(owner, ws.id);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "client-id.apps.googleusercontent.com",
      redirect_uri: `${WEB_ORIGIN}/v1/integrations/google/callback`,
      response_type: "code",
      scope: `openid email ${CALENDAR}`,
      access_type: "offline",
      prompt: "consent",
      code_challenge_method: "S256",
      login_hint: owner.email,
    });
    expect(url.searchParams.get("state")).toHaveLength(32);
    expect(url.searchParams.get("client_secret")).toBeNull();
    const gmail = await authorize(owner, ws.id, "gmail");
    expect(gmail.searchParams.get("scope")).toBe(`openid email ${GMAIL_SCOPES}`);
  });

  it("connects: exchanges the code with the matching verifier, stores the grant encrypted, never returns it", async () => {
    const owner = await signUp(app);
    const ws = await workspaceFor(owner);
    const url = await authorize(owner, ws.id);
    const back = await callback(owner, { state: url.searchParams.get("state")!, code: "good-code", scope: CALENDAR });
    expect(back.toString()).toBe(`${WEB_ORIGIN}/integrations/google-calendar?google=connected`);

    const exchange = exchanges[0]!;
    expect(exchange.get("client_secret")).toBe("client-secret");
    expect(exchange.get("redirect_uri")).toBe(`${WEB_ORIGIN}/v1/integrations/google/callback`);
    const challenge = createHash("sha256").update(exchange.get("code_verifier")!).digest("base64url");
    expect(challenge).toBe(url.searchParams.get("code_challenge"));

    const row = await prisma.integration.findUniqueOrThrow({
      where: { workspaceId_provider: { workspaceId: ws.id, provider: "GOOGLE_CALENDAR" } },
    });
    expect(row.encryptedToken).not.toContain("refresh-secret");
    expect(decryptSecret(row.encryptedToken, process.env.ENCRYPTION_KEY!)).toBe("refresh-secret-123456");
    const list = await owner.browser.get(`/v1/workspaces/${ws.id}/integrations`).expect(200);
    expect(JSON.stringify(list.body)).not.toContain("refresh-secret");
    expect(integrationListSchema.parse(list.body).items).toEqual([
      expect.objectContaining({ provider: "GOOGLE_CALENDAR", status: "CONNECTED", accountLogin: "harsh@example.com" }),
    ]);
    // The state works once.
    const replay = await callback(owner, { state: url.searchParams.get("state")!, code: "good-code" });
    expect(replay.searchParams.get("google")).toBe("expired");
  });

  it("refuses a connection missing the permissions it needs, and tells Google to forget it", async () => {
    const owner = await signUp(app);
    const ws = await workspaceFor(owner);
    grantedScope = "openid email https://www.googleapis.com/auth/gmail.readonly"; // compose unticked
    const url = await authorize(owner, ws.id, "gmail");
    const back = await callback(owner, { state: url.searchParams.get("state")!, code: "good-code" });
    expect(back.toString()).toBe(`${WEB_ORIGIN}/integrations/gmail?google=missing_permissions`);
    expect(revoked).toEqual(["refresh-secret-123456"]);
    expect(await prisma.integration.count()).toBe(0);
  });

  it("handles a cancelled sign-in, someone else's sign-in, and members who can't manage integrations", async () => {
    const owner = await signUp(app, "Owner");
    const other = await signUp(app, "Other");
    const ws = await workspaceFor(owner);
    const url = await authorize(owner, ws.id);
    const state = url.searchParams.get("state")!;

    // Another signed-in person can't finish (or use up) the owner's sign-in.
    expect((await callback(other, { state, code: "good-code" })).searchParams.get("google")).toBe("expired");
    expect(exchanges).toHaveLength(0);

    const denied = await authorize(owner, ws.id);
    expect(
      (await callback(owner, { state: denied.searchParams.get("state")!, error: "access_denied" })).toString(),
    ).toBe(`${WEB_ORIGIN}/integrations/google-calendar?google=denied`);

    await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: other.email }).expect(201);
    await other.browser.post(`/v1/workspaces/${ws.id}/integrations/google-calendar/authorize`).expect(403);
    // Not a Google service this page knows.
    await owner.browser.post(`/v1/workspaces/${ws.id}/integrations/outlook/authorize`).expect(422);
    expect(await prisma.integration.count()).toBe(0);
  });

  it("checks and disconnects, revoking the grant", async () => {
    const owner = await signUp(app);
    const ws = await workspaceFor(owner);
    const url = await authorize(owner, ws.id);
    await callback(owner, { state: url.searchParams.get("state")!, code: "good-code" });
    const base = `/v1/workspaces/${ws.id}/integrations/google-calendar`;

    expect(integrationSchema.parse((await owner.browser.post(`${base}/check`).expect(200)).body).status).toBe(
      "CONNECTED",
    );
    refreshOk = false;
    expect(integrationSchema.parse((await owner.browser.post(`${base}/check`).expect(200)).body).status).toBe(
      "INVALID",
    );

    await owner.browser.delete(base).expect(204);
    expect(revoked).toEqual(["refresh-secret-123456"]);
    expect(await prisma.integration.count()).toBe(0);
    const audit = await prisma.auditLog.findMany({
      where: { workspaceId: ws.id },
      select: { action: true, targetId: true },
    });
    expect(audit).toEqual(
      expect.arrayContaining([
        { action: "integration.connected", targetId: "GOOGLE_CALENDAR" },
        { action: "integration.disconnected", targetId: "GOOGLE_CALENDAR" },
      ]),
    );
  });
});
