import { type AddressInfo } from "node:net";
import { type Server } from "node:http";
import {
  agentSchema,
  apiErrorSchema,
  runEventListSchema,
  runMessageSchema,
  runSchema,
  voiceServerMessageSchema,
  voiceStatusSchema,
  workspaceSchema,
} from "@agentos/contracts";
import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { z } from "zod";
import { type PrismaService } from "../src/infrastructure/database/prisma.service";
import {
  createIntegrationApp,
  integrationEnabled,
  resetDatabase,
  signUp,
  type TestUser,
  WEB_ORIGIN,
} from "./support/integration-app";

const sendResponse = z.object({ message: runMessageSchema, run: runSchema });

/** Stands in for Deepgram: checks the key, answers audio with a transcript plus provider-only metadata. */
async function fakeDeepgram() {
  const seen: { auth?: string; url?: string; audioBytes: number; closeStream: boolean } = {
    audioBytes: 0,
    closeStream: false,
  };
  const wss = new WebSocketServer({ port: 0 });
  wss.on("connection", (socket, req) => {
    seen.auth = req.headers.authorization;
    seen.url = req.url;
    socket.send(JSON.stringify({ type: "Metadata", request_id: "internal-id", model_info: { name: "nova-3" } }));
    socket.on("message", (data, isBinary) => {
      if (!isBinary) {
        if (JSON.parse(data.toString()).type === "CloseStream") {
          seen.closeStream = true;
          socket.close(1000);
        }
        return;
      }
      seen.audioBytes += (data as Buffer).length;
      socket.send(
        JSON.stringify({
          type: "Results",
          is_final: true,
          speech_final: true,
          channel: { alternatives: [{ transcript: "play my favourite song", confidence: 0.99 }] },
          metadata: { request_id: "internal-id" },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => wss.on("listening", () => resolve()));
  return { url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/v1/listen`, seen, close: () => wss.close() };
}

describe.runIf(integrationEnabled)("interrupts, memory cleanup and voice", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let deepgram: Awaited<ReturnType<typeof fakeDeepgram>>;
  let base: string;

  beforeAll(async () => {
    deepgram = await fakeDeepgram();
    ({ app, prisma } = await createIntegrationApp({
      env: { DEEPGRAM_API_KEY: "test-deepgram-key", DEEPGRAM_URL: deepgram.url },
    }));
    const server = app.getHttpServer() as Server;
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await resetDatabase(prisma);
    await app?.close();
    deepgram?.close();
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
    const run = runSchema.parse(
      (await user.browser.post(`/v1/workspaces/${ws.id}/agents/${agent.id}/runs`).send({ objective: "Open Chrome" }))
        .body,
    );
    return { ws, agent, run, messages: `/v1/workspaces/${ws.id}/runs/${run.id}/messages` };
  }

  describe("interrupting a run", () => {
    it("records the message, shows it as the person's words, and audits it", async () => {
      const user = await signUp(app);
      const { ws, run, messages } = await setup(user);
      await prisma.run.update({ where: { id: run.id }, data: { status: "RUNNING" } });

      const sent = sendResponse.parse(
        (await user.browser.post(messages).send({ text: "Use Safari instead", source: "VOICE" }).expect(201)).body,
      );
      expect(sent.message).toMatchObject({ text: "Use Safari instead", source: "VOICE" });
      expect(sent.run.status).toBe("RUNNING");
      const stored = await prisma.runMessage.findUniqueOrThrow({ where: { id: sent.message.id } });
      expect(stored).toMatchObject({ authorId: user.id, deliveredAt: null });

      const events = runEventListSchema.parse(
        (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}/events`).expect(200)).body,
      );
      const said = events.items.find((e) => e.type === "user.message");
      // Exactly the person's words and how they said it; never internal ids or who-by fields.
      expect(said?.payload).toEqual({ text: "Use Safari instead", source: "VOICE" });
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "run.interrupted" } });
      expect(audit).toMatchObject({ actorId: user.id, targetId: run.id });

      // Typed is the default; empty text is rejected.
      expect(
        sendResponse.parse((await user.browser.post(messages).send({ text: "and mute it" }).expect(201)).body).message
          .source,
      ).toBe("TYPED");
      const empty = await user.browser.post(messages).send({ text: "  " }).expect(422);
      expect(apiErrorSchema.parse(empty.body).error.code).toBe("VALIDATION_FAILED");
    });

    it("withdraws pending approvals and resumes a run that was waiting on them", async () => {
      const user = await signUp(app);
      const { ws, run, messages } = await setup(user);
      const task = await prisma.task.create({
        data: {
          runId: run.id,
          key: "t1",
          position: 0,
          title: "Note",
          objective: "Note",
          capability: "DESKTOP",
          status: "WAITING_FOR_APPROVAL",
        },
      });
      await prisma.run.update({ where: { id: run.id }, data: { status: "WAITING_FOR_APPROVAL" } });
      const approval = await prisma.approvalRequest.create({
        data: {
          workspaceId: ws.id,
          runId: run.id,
          taskId: task.id,
          toolCallId: "call-1",
          action: "run_applescript",
          summary: "Run a script",
        },
      });

      const sent = sendResponse.parse(
        (await user.browser.post(messages).send({ text: "Don't, open Notes instead" }).expect(201)).body,
      );
      expect(sent.run).toMatchObject({ status: "RUNNING", pendingApprovals: 0 });
      expect(await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({
        status: "CANCELLED",
        resolvedById: user.id,
      });
      const types = (await prisma.runEvent.findMany({ where: { runId: run.id }, orderBy: { sequence: "asc" } })).map(
        (e) => e.type,
      );
      expect(types).toEqual(["run.created", "user.message", "approval.resolved", "run.status"]);
    });

    it("refuses finished and stopping runs, other members' runs, and other workspaces", async () => {
      const owner = await signUp(app, "Owner");
      const member = await signUp(app, "Member");
      const outsider = await signUp(app, "Outsider");
      const { ws, run, messages } = await setup(owner);
      await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);
      await prisma.run.update({ where: { id: run.id }, data: { status: "RUNNING" } });

      const forbidden = await member.browser.post(messages).send({ text: "hi" }).expect(403);
      expect(apiErrorSchema.parse(forbidden.body).error.code).toBe("INSUFFICIENT_ROLE");
      await outsider.browser.post(messages).send({ text: "hi" }).expect(404);

      await prisma.run.update({ where: { id: run.id }, data: { status: "CANCEL_REQUESTED" } });
      expect(
        apiErrorSchema.parse((await owner.browser.post(messages).send({ text: "x" }).expect(409)).body).error.code,
      ).toBe("RUN_STOPPING");
      await prisma.run.update({ where: { id: run.id }, data: { status: "SUCCEEDED" } });
      expect(
        apiErrorSchema.parse((await owner.browser.post(messages).send({ text: "x" }).expect(409)).body).error.code,
      ).toBe("RUN_FINISHED");
      expect(await prisma.runMessage.count()).toBe(0);
    });

    it("continues a finished run when asked (the voice notch, ADR 0017), never a cancelled one", async () => {
      const owner = await signUp(app, "Owner");
      const { run, messages } = await setup(owner);
      const finishedAt = new Date();
      await prisma.run.update({
        where: { id: run.id },
        data: { status: "SUCCEEDED", finishedAt, summary: "Paris.", startedAt: finishedAt },
      });

      const sent = sendResponse.parse(
        (await owner.browser.post(messages).send({ text: "And Japan?", source: "VOICE", continue: true }).expect(201))
          .body,
      );
      expect(sent.run).toMatchObject({ status: "QUEUED", finishedAt: null, summary: null });
      const stored = await prisma.run.findUniqueOrThrow({ where: { id: run.id } });
      expect(stored.startedAt).toEqual(finishedAt); // its history stays: only the outcome is reopened
      const status = await prisma.runEvent.findFirstOrThrow({
        where: { runId: run.id, type: "run.status" },
        orderBy: { sequence: "desc" },
      });
      expect(status.payload).toMatchObject({ from: "SUCCEEDED", to: "QUEUED" });
      expect(await prisma.runMessage.count({ where: { runId: run.id, deliveredAt: null } })).toBe(1);

      await prisma.run.update({ where: { id: run.id }, data: { status: "FAILED" } });
      await owner.browser.post(messages).send({ text: "try again", continue: true }).expect(201);

      await prisma.run.update({ where: { id: run.id }, data: { status: "CANCELLED" } });
      expect(
        apiErrorSchema.parse((await owner.browser.post(messages).send({ text: "x", continue: true }).expect(409)).body)
          .error.code,
      ).toBe("RUN_FINISHED");
      await prisma.run.update({ where: { id: run.id }, data: { status: "SUCCEEDED" } });
      expect(
        apiErrorSchema.parse((await owner.browser.post(messages).send({ text: "x" }).expect(409)).body).error.code,
      ).toBe("RUN_FINISHED");
    });
  });

  it("records spoken runs and what they continue, only within the workspace", async () => {
    const user = await signUp(app);
    const other = await signUp(app);
    const { ws, agent, run } = await setup(user);
    const foreign = await setup(other);
    const runs = `/v1/workspaces/${ws.id}/agents/${agent.id}/runs`;
    const follow = runSchema.parse(
      (
        await user.browser
          .post(runs)
          .send({ objective: "call it portfolio", source: "VOICE", followUpOf: run.id })
          .expect(201)
      ).body,
    );
    expect(await prisma.run.findUniqueOrThrow({ where: { id: follow.id } })).toMatchObject({
      inputSource: "VOICE",
      previousRunId: run.id,
    });
    const leak = await user.browser.post(runs).send({ objective: "x", followUpOf: foreign.run.id }).expect(404);
    expect(apiErrorSchema.parse(leak.body).error.code).toBe("RUN_NOT_FOUND");
  });

  it("keeps a spoken request's timing for latency reports, and never shows it", async () => {
    const user = await signUp(app);
    const { ws, agent } = await setup(user);
    const runs = `/v1/workspaces/${ws.id}/agents/${agent.id}/runs`;
    const timing = { sinceListeningMs: 5_300, sinceSpeechEndMs: 740 };
    const created = runSchema.parse(
      (await user.browser.post(runs).send({ objective: "Open Safari.", source: "VOICE", timing }).expect(201)).body,
    );
    const event = await prisma.runEvent.findFirstOrThrow({ where: { runId: created.id, type: "run.created" } });
    expect(event.payload).toMatchObject({ timing });
    const events = await user.browser.get(`/v1/workspaces/${ws.id}/runs/${created.id}/events`).expect(200);
    expect(JSON.stringify(events.body)).not.toContain("sinceSpeechEndMs");
    for (const bad of [
      { sinceListeningMs: -1, sinceSpeechEndMs: 0 },
      { sinceListeningMs: 1, sinceSpeechEndMs: 1, x: 1 },
    ]) {
      await user.browser.post(runs).send({ objective: "x", timing: bad }).expect(422);
    }
  });

  it("forgets what agents remembered about someone when they leave the workspace", async () => {
    const owner = await signUp(app, "Owner");
    const member = await signUp(app, "Member");
    const { ws } = await setup(owner);
    await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);
    for (const userId of [owner.id, member.id]) {
      await prisma.agentMemory.create({
        data: { workspaceId: ws.id, userId, kind: "PREFERENCE", subject: "favorite song", content: "Galat Karam" },
      });
    }
    await owner.browser.delete(`/v1/workspaces/${ws.id}/members/${member.id}`).expect(204);
    expect(await prisma.agentMemory.findMany({ select: { userId: true } })).toEqual([{ userId: owner.id }]);
  });

  describe("voice", () => {
    const open = (headers: Record<string, string>) => new WebSocket(`${base}/v1/voice/listen`, { headers });
    const status = (socket: WebSocket) =>
      new Promise<number>((resolve) => {
        socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
        socket.on("open", () => resolve(101));
      });

    it("reports availability", async () => {
      const user = await signUp(app);
      expect(voiceStatusSchema.parse((await user.browser.get("/v1/voice").expect(200)).body)).toEqual({
        available: true,
      });
    });

    it("needs a session, and a cookie session must come from the web app's origin", async () => {
      const user = await signUp(app);
      expect(await status(open({ origin: WEB_ORIGIN }))).toBe(401);
      expect(await status(open({ cookie: user.cookie, origin: "https://evil.example" }))).toBe(403);
      expect(await status(open({ cookie: user.cookie }))).toBe(403);
    });

    it("relays audio with the server's key and sends back only the words", async () => {
      const user = await signUp(app);
      const socket = open({ cookie: user.cookie, origin: WEB_ORIGIN });
      const received: unknown[] = [];
      const done = new Promise<void>((resolve) => socket.on("close", () => resolve()));
      socket.on("message", (data) => {
        const message = JSON.parse(data.toString()) as unknown;
        received.push(message);
        if (voiceServerMessageSchema.parse(message).type === "ready") socket.send(Buffer.alloc(3_200));
        if ((message as { type: string }).type === "transcript") socket.send(JSON.stringify({ type: "stop" }));
      });
      await done;

      expect(deepgram.seen.auth).toBe("Token test-deepgram-key");
      expect(deepgram.seen.url).toContain("encoding=linear16");
      expect(deepgram.seen.url).toContain("sample_rate=16000");
      expect(deepgram.seen.audioBytes).toBe(3_200);
      expect(deepgram.seen.closeStream).toBe(true);
      expect(received).toEqual([
        { type: "ready" },
        { type: "transcript", text: "play my favourite song", isFinal: true, speechFinal: true },
      ]);
      // Provider details (request ids, model names, confidences) never reach the browser.
      expect(JSON.stringify(received)).not.toMatch(/internal-id|nova|confidence|metadata/i);
    });
  });
});
