import {
  agentSchema,
  apiErrorSchema,
  approvalListSchema,
  resumeSchema,
  runSchema,
  workspaceSchema,
} from "@agentos/contracts";
import { type INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type PrismaService } from "../src/infrastructure/database/prisma.service";
import {
  createIntegrationApp,
  integrationEnabled,
  resetDatabase,
  signUp,
  type TestUser,
} from "./support/integration-app";
import { minimalPdf } from "./support/pdf";

const RESUME = ["Ada Lovelace", "ada@example.com", "Senior Engineer, Analytical Engines Ltd, 2019-2024"];

describe.runIf(integrationEnabled)("resumes (ADR 0014)", () => {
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

  const upload = (user: TestUser, body: Record<string, unknown>) => user.browser.put("/v1/me/resume").send(body);
  const pdf = (lines = RESUME) => ({
    fileName: "ada.pdf",
    contentType: "application/pdf",
    data: minimalPdf(lines).toString("base64"),
  });

  /** A run the worker paused to ask its starter for a resume. */
  async function waitingForResume(user: TestUser) {
    const ws = workspaceSchema.parse(
      (await user.browser.post("/v1/workspaces").send({ name: "Jobs" }).expect(201)).body,
    );
    const agent = agentSchema.parse(
      (
        await user.browser
          .post(`/v1/workspaces/${ws.id}/agents`)
          .send({ name: "Job applier", description: "Applies to jobs for me." })
          .expect(201)
      ).body,
    );
    const run = runSchema.parse(
      (
        await user.browser
          .post(`/v1/workspaces/${ws.id}/agents/${agent.id}/runs`)
          .send({ objective: "Apply to https://jobs.lever.co/acme/1" })
          .expect(201)
      ).body,
    );
    const task = await prisma.task.create({
      data: {
        runId: run.id,
        key: "t1",
        position: 0,
        title: "Apply",
        objective: "Apply",
        capability: "BROWSER",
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
        action: "request_resume",
        summary: "Upload your resume so the agent can fill in applications",
        details: { resume: "A PDF, Word (.docx) or text file." },
      },
    });
    return { ws, run, approval };
  }

  it("stores a resume encrypted, shows only a preview, replaces and removes it", async () => {
    const user = await signUp(app);
    expect((await user.browser.get("/v1/me/resume").expect(200)).body).toEqual({ resume: null });

    const stored = resumeSchema.parse((await upload(user, pdf()).expect(200)).body);
    expect(stored).toMatchObject({ fileName: "ada.pdf", contentType: "application/pdf", resumedRuns: 0 });
    expect(stored.preview).toContain("Ada Lovelace");
    expect(stored).not.toHaveProperty("data");

    const row = await prisma.resume.findUniqueOrThrow({ where: { userId: user.id } });
    expect(row.encryptedText).toMatch(/^v1:/);
    expect(row.encryptedText).not.toContain("Ada");
    expect(row.encryptedFile).not.toContain(pdf().data.slice(0, 20));

    const text = {
      fileName: "cv.txt",
      contentType: "text/plain",
      data: Buffer.from(`${RESUME.join("\n")}\nGrace`).toString("base64"),
    };
    expect(resumeSchema.parse((await upload(user, text).expect(200)).body).preview).toContain("Grace");
    expect(await prisma.resume.count()).toBe(1);

    await user.browser.delete("/v1/me/resume").expect(204);
    await user.browser.delete("/v1/me/resume").expect(404);
  });

  it("refuses unreadable, mislabelled and oversized files", async () => {
    const user = await signUp(app);
    const scanned = apiErrorSchema.parse((await upload(user, pdf([])).expect(422)).body);
    expect(scanned.error.code).toBe("RESUME_UNREADABLE");
    const fake = apiErrorSchema.parse(
      (await upload(user, { ...pdf(), data: Buffer.from("hello there, not a pdf").toString("base64") }).expect(422))
        .body,
    );
    expect(fake.error.message).toBe("This isn't a PDF file.");
    await upload(user, { ...pdf(), contentType: "image/png" }).expect(422);
    await upload(user, { ...pdf(), fileName: "../../etc/passwd" }).expect(422);
    await upload(user, { ...pdf(), data: "A".repeat(7_100_000) }).expect(422);
  });

  it("a run waiting for a resume can't be approved without one, and continues once it's uploaded", async () => {
    const user = await signUp(app);
    const { ws, run, approval } = await waitingForResume(user);

    const inbox = approvalListSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/approvals`).expect(200)).body,
    );
    expect(inbox.items[0]).toMatchObject({ kind: "resume", details: { Resume: "A PDF, Word (.docx) or text file." } });
    expect(inbox.items[0]).not.toHaveProperty("action");

    const refused = await user.browser
      .post(`/v1/workspaces/${ws.id}/approvals/${approval.id}/approve`)
      .send({})
      .expect(409);
    expect(apiErrorSchema.parse(refused.body).error.code).toBe("RESUME_REQUIRED");

    const stored = resumeSchema.parse((await upload(user, pdf()).expect(200)).body);
    expect(stored.resumedRuns).toBe(1);
    const decided = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    expect(decided).toMatchObject({ status: "APPROVED", resolvedById: user.id });
    const resumed = runSchema.parse(
      (await user.browser.get(`/v1/workspaces/${ws.id}/runs/${run.id}`).expect(200)).body,
    );
    expect(resumed.status).toBe("RUNNING");
  });

  it("only resumes the uploader's own runs", async () => {
    const owner = await signUp(app);
    const { approval } = await waitingForResume(owner);
    const someoneElse = await signUp(app);
    expect(resumeSchema.parse((await upload(someoneElse, pdf()).expect(200)).body).resumedRuns).toBe(0);
    expect((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe("PENDING");
  });
});
