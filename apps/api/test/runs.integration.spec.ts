import {
  agentSchema,
  apiErrorSchema,
  approvalListSchema,
  approvalSchema,
  runEventListSchema,
  runListSchema,
  runSchema,
  taskListSchema,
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

describe.runIf(integrationEnabled)("runs and approvals", () => {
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

  async function setup(user: TestUser) {
    const ws = workspaceSchema.parse(
      (await user.browser.post("/v1/workspaces").send({ name: "Team" }).expect(201)).body,
    );
    const agent = agentSchema.parse(
      (
        await user.browser
          .post(`/v1/workspaces/${ws.id}/agents`)
          .send({ name: "Desktop agent", description: "Works in my Mac apps." })
          .expect(201)
      ).body,
    );
    return { ws, agent, runs: `/v1/workspaces/${ws.id}/agents/${agent.id}/runs` };
  }

  /** Simulates the worker parking a run on an outward action. */
  async function parkWithApproval(runId: string, workspaceId: string) {
    const task = await prisma.task.create({
      data: {
        runId,
        key: "t1",
        position: 0,
        title: "Note",
        objective: "Note",
        capability: "DESKTOP",
        status: "WAITING_FOR_APPROVAL",
      },
    });
    await prisma.run.update({ where: { id: runId }, data: { status: "WAITING_FOR_APPROVAL" } });
    return prisma.approvalRequest.create({
      data: {
        workspaceId,
        runId,
        taskId: task.id,
        toolCallId: "call-1",
        action: "create_note",
        summary: "Create the note “Lunch”",
        details: { title: "Lunch", body: "Soup" },
      },
    });
  }

  it("creates a queued run that records the agent version, with a run.created event", async () => {
    const user = await signUp(app);
    const { ws, agent, runs } = await setup(user);
    const run = runSchema.parse(
      (await user.browser.post(runs).send({ objective: "Create a note about lunch" }).expect(201)).body,
    );
    expect(run).toMatchObject({
      status: "QUEUED",
      objective: "Create a note about lunch",
      agent: { id: agent.id, name: "Desktop agent", version: 1 },
      pendingApprovals: 0,
      createdBy: { id: user.id },
    });

    const events = runEventListSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}/events`).expect(200)).body,
    );
    expect(events.items.map((e) => [e.sequence, e.type])).toEqual([[1, "run.created"]]);
    expect(events.lastSequence).toBe(1);
    const tasks = taskListSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}/tasks`).expect(200)).body,
    );
    expect(tasks.items).toEqual([]);
  });

  it("is idempotent per key and rejects runs of archived agents", async () => {
    const user = await signUp(app);
    const { ws, agent, runs } = await setup(user);
    const first = await user.browser.post(runs).send({ objective: "A", idempotencyKey: "key-1" }).expect(201);
    const again = await user.browser.post(runs).send({ objective: "B", idempotencyKey: "key-1" }).expect(200);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.objective).toBe("A");
    expect(await prisma.run.count()).toBe(1);

    await user.browser.post(runs).send({ objective: "" }).expect(422);
    await user.browser.delete(`/v1/workspaces/${ws.id}/agents/${agent.id}`).expect(200);
    const archived = await user.browser.post(runs).send({ objective: "C" }).expect(409);
    expect(apiErrorSchema.parse(archived.body).error.code).toBe("AGENT_ARCHIVED");
  });

  it("starts a request that names no agent with the person's latest agent, for the worker to hand over", async () => {
    const user = await signUp(app);
    const { ws, agent, runs } = await setup(user);
    const unaddressed = `/v1/workspaces/${ws.id}/runs`;
    // With one agent there's nothing to pick.
    const only = runSchema.parse(
      (await user.browser.post(unaddressed).send({ objective: "Open Notes" }).expect(201)).body,
    );
    expect(only.agent.id).toBe(agent.id);
    expect(await prisma.run.findUniqueOrThrow({ where: { id: only.id } })).toMatchObject({ pickAgent: false });

    const reviewer = agentSchema.parse(
      (
        await user.browser
          .post(`/v1/workspaces/${ws.id}/agents`)
          .send({ name: "PR reviewer", description: "Reviews my pull requests." })
          .expect(201)
      ).body,
    );
    await user.browser.post(runs).send({ objective: "Open Safari" }).expect(201);
    const picked = runSchema.parse(
      (await user.browser.post(unaddressed).send({ objective: "Check my pull requests", source: "VOICE" }).expect(201))
        .body,
    );
    // The person's most recent agent until the worker decides; the newer agent isn't preferred just for being new.
    expect(picked.agent.id).toBe(agent.id);
    expect(picked.agent.id).not.toBe(reviewer.id);
    expect(await prisma.run.findUniqueOrThrow({ where: { id: picked.id } })).toMatchObject({ pickAgent: true });

    // The hand-off shows as one plain event; jev's confidence stays internal.
    await prisma.runEvent.create({
      data: {
        runId: picked.id,
        workspaceId: ws.id,
        sequence: 2,
        type: "run.agent_picked",
        payload: { agentId: reviewer.id, name: "PR reviewer", confidence: 0.92 },
      },
    });
    const events = runEventListSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${picked.id}/events`).expect(200)).body,
    );
    expect(events.items.at(-1)).toMatchObject({ type: "run.agent", payload: { name: "PR reviewer" } });
    expect(JSON.stringify(events)).not.toContain("confidence");
  });

  it("refuses a request that names no agent when there are none", async () => {
    const user = await signUp(app);
    const ws = workspaceSchema.parse(
      (await user.browser.post("/v1/workspaces").send({ name: "Empty" }).expect(201)).body,
    );
    const response = await user.browser
      .post(`/v1/workspaces/${ws.id}/runs`)
      .send({ objective: "Open Notes" })
      .expect(409);
    expect(apiErrorSchema.parse(response.body).error.code).toBe("NO_AGENTS");
  });

  it("lists runs newest first with status and agent filters, and paginates", async () => {
    const user = await signUp(app);
    const { ws, runs } = await setup(user);
    for (const objective of ["one", "two", "three"]) await user.browser.post(runs).send({ objective }).expect(201);
    const done = await prisma.run.findFirstOrThrow({ where: { objective: "one" } });
    await prisma.run.update({ where: { id: done.id }, data: { status: "SUCCEEDED" } });

    const base = `/v1/workspaces/${ws.id}/runs`;
    const all = runListSchema.parse((await user.browser.get(base).expect(200)).body);
    expect(all.items.map((r) => r.objective)).toEqual(["three", "two", "one"]);
    const active = runListSchema.parse((await user.browser.get(`${base}?status=ACTIVE`).expect(200)).body);
    expect(active.items.map((r) => r.objective)).toEqual(["three", "two"]);
    const page1 = runListSchema.parse((await user.browser.get(`${base}?limit=2`).expect(200)).body);
    const page2 = runListSchema.parse(
      (await user.browser.get(`${base}?limit=2&cursor=${page1.nextCursor}`).expect(200)).body,
    );
    expect(page2.items.map((r) => r.objective)).toEqual(["one"]);
  });

  it("never exposes internal names: events, runs, steps and approvals are rewritten for people", async () => {
    const user = await signUp(app);
    const { ws, runs } = await setup(user);
    const run = runSchema.parse((await user.browser.post(runs).send({ objective: "Play a song" }).expect(201)).body);
    const internal: [string, Record<string, unknown>][] = [
      ["run.routed", { capability: "DESKTOP", via: "jev", confidence: 0.97 }],
      [
        "tool.call",
        {
          tool: "play_youtube",
          effect: "local",
          args: { query: "galat karam" },
          summary: "Play “galat karam” on YouTube",
        },
      ],
      [
        "tool.result",
        {
          tool: "play_youtube",
          ok: true,
          preview: "Opened https://www.youtube.com/watch?v=x",
          summary: "Play “galat karam” on YouTube",
        },
      ],
      ["tool.call", { tool: "run_applescript", effect: "outward", args: { script: "set volume output volume 50" } }],
      ["review.result", { check: "objective", verdict: "unclear", probability: 0.19 }],
      ["log", { level: "info", message: "jev is unavailable: TypeSafe rejected the API key." }],
      ["claude_code.output", { kind: "text", text: "Claude Code says hi" }],
      ["approval.requested", { approvalId: "a1", action: "run_applescript", summary: "Set the volume to 50%" }],
    ];
    for (const [i, [type, payload]] of internal.entries()) {
      await prisma.runEvent.create({
        data: { workspaceId: ws.id, runId: run.id, sequence: i + 2, type, payload: payload as object },
      });
    }

    const events = runEventListSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}/events`).expect(200)).body,
    );
    expect(events.items.map((e) => [e.type, e.payload])).toEqual([
      ["run.created", {}],
      ["action.started", { text: "Play “galat karam” on YouTube" }],
      ["action.finished", { text: "Play “galat karam” on YouTube", ok: true }],
      ["action.started", { text: "Work on the task" }],
      ["approval.requested", { approvalId: "a1", summary: "Set the volume to 50%" }],
    ]);
    expect(events.lastSequence).toBe(internal.length + 1); // the cursor still moves past hidden events
    const raw = JSON.stringify(events);
    for (const secret of [
      "play_youtube",
      "run_applescript",
      "jev",
      "TypeSafe",
      "DESKTOP",
      "Claude Code",
      "volume output",
      "args",
    ]) {
      expect(raw).not.toContain(secret);
    }

    const detail = (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}`).expect(200)).body as object;
    expect(detail).not.toHaveProperty("usage");
    await parkWithApproval(run.id, ws.id);
    const tasks = (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}/tasks`).expect(200)).body as {
      items: object[];
    };
    expect(tasks.items[0]).not.toHaveProperty("capability");
    const approvals = (await user.browser.get(`/v1/workspaces/${ws.id}/approvals?status=PENDING`).expect(200)).body as {
      items: object[];
    };
    expect(approvals.items[0]).not.toHaveProperty("action");
  });

  it("streams events over SSE with replay and ends once the run has finished", async () => {
    const user = await signUp(app);
    const { ws, runs } = await setup(user);
    const run = runSchema.parse((await user.browser.post(runs).send({ objective: "Hello" }).expect(201)).body);
    await prisma.run.update({ where: { id: run.id }, data: { status: "FAILED" } });

    const res = await request(app.getHttpServer())
      .get(`/v1/workspaces/${ws.id}/runs/${run.id}/stream`)
      .set("Cookie", user.cookie)
      .buffer(true)
      .parse((response, callback) => {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString()));
        response.on("end", () => callback(null, text));
      })
      .expect(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const body = res.body as string;
    expect(body).toContain("id: 1\nevent: run-event");
    expect(body).toContain('"type":"run.created"');
    expect(body).toContain('event: end\ndata: {"status":"FAILED"}');

    // Resuming after the last seen id replays nothing old.
    const resumed = await request(app.getHttpServer())
      .get(`/v1/workspaces/${ws.id}/runs/${run.id}/stream`)
      .set("Cookie", user.cookie)
      .set("Last-Event-ID", "1")
      .buffer(true)
      .parse((response, callback) => {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString()));
        response.on("end", () => callback(null, text));
      })
      .expect(200);
    expect(resumed.body as string).not.toContain("run.created");
  });

  it("cancels queued runs immediately and refuses to cancel finished ones", async () => {
    const user = await signUp(app);
    const { ws, runs } = await setup(user);
    const run = runSchema.parse((await user.browser.post(runs).send({ objective: "Hello" }).expect(201)).body);
    const cancelled = runSchema.parse(
      (await user.browser.post(`/v1/workspaces/${ws.id}/runs/${run.id}/cancel`).expect(200)).body,
    );
    expect(cancelled.status).toBe("CANCELLED");
    const again = await user.browser.post(`/v1/workspaces/${ws.id}/runs/${run.id}/cancel`).expect(409);
    expect(apiErrorSchema.parse(again.body).error.code).toBe("RUN_FINISHED");

    const running = runSchema.parse((await user.browser.post(runs).send({ objective: "Busy" }).expect(201)).body);
    await prisma.run.update({ where: { id: running.id }, data: { status: "RUNNING" } });
    const requested = runSchema.parse(
      (await user.browser.post(`/v1/workspaces/${ws.id}/runs/${running.id}/cancel`).expect(200)).body,
    );
    expect(requested.status).toBe("CANCEL_REQUESTED");
  });

  it("approving the last pending approval resumes the run; decisions are final", async () => {
    const user = await signUp(app);
    const { ws, runs } = await setup(user);
    const run = runSchema.parse((await user.browser.post(runs).send({ objective: "Note" }).expect(201)).body);
    const approval = await parkWithApproval(run.id, ws.id);

    const inbox = approvalListSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/approvals`).expect(200)).body,
    );
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({
      summary: "Create the note “Lunch”",
      agentName: "Desktop agent",
      runObjective: "Note",
      details: { Title: "Lunch", Text: "Soup" },
    });
    expect(
      runSchema.parse((await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}`).expect(200)).body)
        .pendingApprovals,
    ).toBe(1);

    const approved = approvalSchema.parse(
      (
        await user.browser
          .post(`/v1/workspaces/${ws.id}/approvals/${approval.id}/approve`)
          .send({ note: "go ahead" })
          .expect(200)
      ).body,
    );
    expect(approved).toMatchObject({ status: "APPROVED", note: "go ahead", resolvedBy: { id: user.id } });
    const resumed = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(resumed.status).toBe("RUNNING");
    const types = (await prisma.runEvent.findMany({ where: { runId: run.id }, orderBy: { sequence: "asc" } })).map(
      (e) => e.type,
    );
    expect(types).toEqual(["run.created", "approval.resolved", "run.status"]);

    const twice = await user.browser.post(`/v1/workspaces/${ws.id}/approvals/${approval.id}/reject`).expect(409);
    expect(apiErrorSchema.parse(twice.body).error.code).toBe("APPROVAL_RESOLVED");
    const empty = approvalListSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/approvals`).expect(200)).body,
    );
    expect(empty.items).toEqual([]);
  });

  it("lets only the run's starter or admins cancel runs and decide approvals", async () => {
    const owner = await signUp(app, "Owner");
    const member = await signUp(app, "Member");
    const { ws, runs } = await setup(owner);
    await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);
    const run = runSchema.parse((await owner.browser.post(runs).send({ objective: "Owner's run" }).expect(201)).body);
    const approval = await parkWithApproval(run.id, ws.id);

    // Members can see the run and the approval…
    await member.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}`).expect(200);
    await member.browser.get(`/v1/workspaces/${ws.id}/approvals`).expect(200);
    // …but can't decide or cancel someone else's run.
    for (const res of [
      await member.browser.post(`/v1/workspaces/${ws.id}/approvals/${approval.id}/approve`),
      await member.browser.post(`/v1/workspaces/${ws.id}/runs/${run.id}/cancel`),
    ]) {
      expect(res.status).toBe(403);
      expect(apiErrorSchema.parse(res.body).error.code).toBe("INSUFFICIENT_ROLE");
    }
    // Members can start their own runs.
    await member.browser.post(runs).send({ objective: "Mine" }).expect(201);
  });

  it("hides other workspaces' runs and approvals as 404", async () => {
    const alice = await signUp(app);
    const mallory = await signUp(app);
    const { ws, runs } = await setup(alice);
    const own = await setup(mallory);
    const run = runSchema.parse(
      (await alice.browser.post(runs).send({ objective: "Secret objective" }).expect(201)).body,
    );
    const approval = await parkWithApproval(run.id, ws.id);

    const viaOwn = `/v1/workspaces/${own.ws.id}`;
    for (const res of [
      await mallory.browser.get(`${viaOwn}/runs/${run.id}`),
      await mallory.browser.get(`${viaOwn}/runs/${run.id}/events`),
      await mallory.browser.get(`${viaOwn}/runs/${run.id}/stream`),
      await mallory.browser.post(`${viaOwn}/runs/${run.id}/cancel`),
    ]) {
      expect(res.status).toBe(404);
      expect(apiErrorSchema.parse(res.body).error.code).toBe("RUN_NOT_FOUND");
    }
    const decide = await mallory.browser.post(`${viaOwn}/approvals/${approval.id}/approve`).expect(404);
    expect(apiErrorSchema.parse(decide.body).error.code).toBe("APPROVAL_NOT_FOUND");
    await mallory.browser.get(`/v1/workspaces/${ws.id}/runs`).expect(404);
    // Running another workspace's agent is impossible too.
    await mallory.browser.post(`${viaOwn}/agents/${run.agent.id}/runs`).send({ objective: "x" }).expect(404);
    const list = runListSchema.parse((await mallory.browser.get(`${viaOwn}/runs`).expect(200)).body);
    expect(JSON.stringify(list)).not.toContain("Secret objective");
  });
});
