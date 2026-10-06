import {
  agentSchema,
  apiErrorSchema,
  registeredRunnerSchema,
  runnerActionSchema,
  runnerListSchema,
  runSchema,
  workspaceSchema,
} from "@agentos/contracts";
import { type INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaService } from "../src/infrastructure/database/prisma.service";
import {
  createIntegrationApp,
  integrationEnabled,
  resetDatabase,
  signUp,
  type TestUser,
} from "./support/integration-app";

describe.runIf(integrationEnabled)("local runners", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma } = await createIntegrationApp());
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await app?.close();
  });
  beforeEach(() => resetDatabase(prisma));

  const asRunner = (token: string) => ({
    post: (path: string) => request(app.getHttpServer()).post(path).set("Authorization", `Bearer ${token}`),
  });

  async function setup(user: TestUser) {
    const ws = workspaceSchema.parse(
      (await user.browser.post("/v1/workspaces").send({ name: "Team" }).expect(201)).body,
    );
    const registered = registeredRunnerSchema.parse(
      (await user.browser.post(`/v1/workspaces/${ws.id}/runners`).send({ name: "MacBook" }).expect(201)).body,
    );
    return { ws, ...registered };
  }

  async function queueAction(workspaceId: string, user: TestUser, capability = "DESKTOP") {
    const agent = agentSchema.parse(
      (
        await user.browser
          .post(`/v1/workspaces/${workspaceId}/agents`)
          .send({ name: "A", description: "B" })
          .expect(201)
      ).body,
    );
    const run = runSchema.parse(
      (
        await user.browser
          .post(`/v1/workspaces/${workspaceId}/agents/${agent.id}/runs`)
          .send({ objective: "x" })
          .expect(201)
      ).body,
    );
    return prisma.runnerAction.create({
      data: { workspaceId, runId: run.id, capability, tool: "create_note", args: { title: "Lunch" } },
    });
  }

  it("registers a runner with a one-time token that is only stored hashed", async () => {
    const user = await signUp(app);
    const { ws, runner, token } = await setup(user);
    expect(token).toMatch(/^agr_/);
    expect(runner).toMatchObject({ name: "MacBook", online: false, canRevoke: true });
    const row = await prisma.runner.findUniqueOrThrow({ where: { id: runner.id } });
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);
    const list = runnerListSchema.parse((await user.browser.get(`/v1/workspaces/${ws.id}/runners`).expect(200)).body);
    expect(list.items.map((r) => r.id)).toEqual([runner.id]);
  });

  it("goes online with a heartbeat, claims approved work atomically, streams progress, and reports results", async () => {
    const user = await signUp(app);
    const { ws, runner, token } = await setup(user);
    const runnerApi = asRunner(token);

    await runnerApi
      .post("/v1/runner/heartbeat")
      .send({ capabilities: ["DESKTOP"], platform: "darwin", version: "0.0.0" })
      .expect(200);
    const online = runnerListSchema.parse((await user.browser.get(`/v1/workspaces/${ws.id}/runners`).expect(200)).body);
    expect(online.items[0]).toMatchObject({ online: true, capabilities: ["DESKTOP"], platform: "darwin" });

    const action = await queueAction(ws.id, user);
    const claimed = runnerActionSchema.parse((await runnerApi.post("/v1/runner/claim").send({}).expect(200)).body);
    expect(claimed).toMatchObject({
      id: action.id,
      tool: "create_note",
      capability: "DESKTOP",
      args: { title: "Lunch" },
    });
    expect((await prisma.runnerAction.findUniqueOrThrow({ where: { id: action.id } })).status).toBe("CLAIMED");

    await runnerApi
      .post(`/v1/runner/actions/${action.id}/progress`)
      .send({ lines: [{ kind: "text", text: "Opening Notes" }] })
      .expect(200);
    const event = await prisma.runEvent.findFirstOrThrow({
      where: { runId: action.runId, type: "claude_code.output" },
    });
    expect(event.payload).toMatchObject({ text: "Opening Notes", runner: "MacBook" });

    await runnerApi
      .post(`/v1/runner/actions/${action.id}/result`)
      .send({ ok: true, output: "Created the note." })
      .expect(200);
    expect(await prisma.runnerAction.findUniqueOrThrow({ where: { id: action.id } })).toMatchObject({
      status: "SUCCEEDED",
      output: "Created the note.",
      runnerId: runner.id,
    });
    const twice = await runnerApi.post(`/v1/runner/actions/${action.id}/result`).send({ ok: false }).expect(409);
    expect(apiErrorSchema.parse(twice.body).error.code).toBe("ACTION_FINISHED");
  });

  it("only hands out work matching the runner's capabilities", async () => {
    const user = await signUp(app);
    const { ws, token } = await setup(user);
    const runnerApi = asRunner(token);
    await runnerApi
      .post("/v1/runner/heartbeat")
      .send({ capabilities: ["CLAUDE_CODE"], platform: "linux", version: "0" })
      .expect(200);
    const desktop = await queueAction(ws.id, user, "DESKTOP");
    const coding = await queueAction(ws.id, user, "CLAUDE_CODE");
    const claimed = runnerActionSchema.parse((await runnerApi.post("/v1/runner/claim").send({}).expect(200)).body);
    expect(claimed.id).toBe(coding.id);
    expect((await prisma.runnerAction.findUniqueOrThrow({ where: { id: desktop.id } })).status).toBe("PENDING");
  }, 40_000);

  it("rejects revoked runners immediately and hands their claimed work back", async () => {
    const user = await signUp(app);
    const { ws, runner, token } = await setup(user);
    const runnerApi = asRunner(token);
    await runnerApi
      .post("/v1/runner/heartbeat")
      .send({ capabilities: ["DESKTOP"], platform: "darwin", version: "0" })
      .expect(200);
    const action = await queueAction(ws.id, user);
    await runnerApi.post("/v1/runner/claim").send({}).expect(200);

    await user.browser.delete(`/v1/workspaces/${ws.id}/runners/${runner.id}`).expect(204);
    const denied = await runnerApi
      .post("/v1/runner/heartbeat")
      .send({ capabilities: [], platform: "x", version: "0" })
      .expect(401);
    expect(apiErrorSchema.parse(denied.body).error.code).toBe("RUNNER_UNAUTHENTICATED");
    expect((await prisma.runnerAction.findUniqueOrThrow({ where: { id: action.id } })).status).toBe("PENDING");
    expect(
      runnerListSchema.parse((await user.browser.get(`/v1/workspaces/${ws.id}/runners`).expect(200)).body).items,
    ).toEqual([]);
  });

  it("never accepts user sessions or garbage on the runner protocol", async () => {
    const user = await signUp(app);
    await user.browser.post("/v1/runner/heartbeat").send({ capabilities: [], platform: "x", version: "0" }).expect(401);
    await asRunner("agr_not-a-real-token").post("/v1/runner/claim").send({}).expect(401);
    await asRunner("not-even-prefixed").post("/v1/runner/claim").send({}).expect(401);
  });

  it("keeps runners and their work inside their workspace", async () => {
    const alice = await signUp(app);
    const mallory = await signUp(app);
    const { ws: aliceWs, runner: aliceRunner } = await setup(alice);
    const { token: malloryToken, ws: malloryWs } = await setup(mallory);
    const action = await queueAction(aliceWs.id, alice);

    const runnerApi = asRunner(malloryToken);
    await runnerApi
      .post("/v1/runner/heartbeat")
      .send({ capabilities: ["DESKTOP"], platform: "darwin", version: "0" })
      .expect(200);
    // Mallory's runner long-polls but must never receive Alice's action.
    const started = Date.now();
    await runnerApi.post("/v1/runner/claim").send({}).expect(204);
    expect(Date.now() - started).toBeGreaterThan(20_000);
    await runnerApi.post(`/v1/runner/actions/${action.id}/result`).send({ ok: true }).expect(404);
    await mallory.browser.delete(`/v1/workspaces/${malloryWs.id}/runners/${aliceRunner.id}`).expect(404);
    expect((await prisma.runnerAction.findUniqueOrThrow({ where: { id: action.id } })).status).toBe("PENDING");
  }, 40_000);

  it("lets members register their own runners but only revoke their own", async () => {
    const owner = await signUp(app);
    const member = await signUp(app);
    const { ws, runner } = await setup(owner);
    await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);
    const mine = registeredRunnerSchema.parse(
      (await member.browser.post(`/v1/workspaces/${ws.id}/runners`).send({ name: "Member laptop" }).expect(201)).body,
    );
    await member.browser.delete(`/v1/workspaces/${ws.id}/runners/${runner.id}`).expect(403);
    await member.browser.delete(`/v1/workspaces/${ws.id}/runners/${mine.runner.id}`).expect(204);
  });
});
