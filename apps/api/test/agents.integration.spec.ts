import {
  agentListSchema,
  agentSchema,
  agentVersionListSchema,
  apiErrorSchema,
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

const DESCRIPTION = "Reviews new pull requests in the connected GitHub repositories and comments on bugs.";

describe.runIf(integrationEnabled)("agents", () => {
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

  async function workspaceFor(user: TestUser, name = "Team") {
    const res = await user.browser.post("/v1/workspaces").send({ name }).expect(201);
    return workspaceSchema.parse(res.body);
  }

  async function addMember(owner: TestUser, workspaceId: string, member: TestUser, role = "MEMBER") {
    await owner.browser.post(`/v1/workspaces/${workspaceId}/members`).send({ email: member.email, role }).expect(201);
  }

  async function createAgent(user: TestUser, workspaceId: string, body: Record<string, unknown> = {}) {
    const res = await user.browser
      .post(`/v1/workspaces/${workspaceId}/agents`)
      .send({ name: "PR Reviewer", description: DESCRIPTION, ...body })
      .expect(201);
    return agentSchema.parse(res.body);
  }

  describe("CRUD and versioning", () => {
    it("creates an agent from a name and description, with a first version", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const agent = await createAgent(user, ws.id);

      expect(agent).toMatchObject({
        workspaceId: ws.id,
        name: "PR Reviewer",
        description: DESCRIPTION,
        status: "ACTIVE",
        version: 1,
        canEdit: true,
        createdBy: { id: user.id, displayName: "Test User" },
      });

      const fetched = agentSchema.parse(
        (await user.browser.get(`/v1/workspaces/${ws.id}/agents/${agent.id}`).expect(200)).body,
      );
      expect(fetched).toEqual(agent);

      const versions = agentVersionListSchema.parse(
        (await user.browser.get(`/v1/workspaces/${ws.id}/agents/${agent.id}/versions`).expect(200)).body,
      );
      expect(versions.items.map((v) => [v.version, v.description])).toEqual([[1, DESCRIPTION]]);
    });

    it("persists in the database, so agents survive restarts", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const agent = await createAgent(user, ws.id);
      const row = await prisma.agent.findUniqueOrThrow({ where: { id: agent.id }, include: { versions: true } });
      expect(row).toMatchObject({ name: "PR Reviewer", workspaceId: ws.id, currentVersion: 1 });
      expect(row.versions).toHaveLength(1);
    });

    it("versions description changes but not renames", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const agent = await createAgent(user, ws.id);
      const path = `/v1/workspaces/${ws.id}/agents/${agent.id}`;

      const renamed = agentSchema.parse((await user.browser.patch(path).send({ name: "Reviewer" }).expect(200)).body);
      expect(renamed).toMatchObject({ name: "Reviewer", version: 1 });

      const described = agentSchema.parse(
        (
          await user.browser
            .patch(path)
            .send({ expectedVersion: 1, description: "Reviews PRs and requests changes on failing CI." })
            .expect(200)
        ).body,
      );
      expect(described.version).toBe(2);

      // Re-sending the same description is not a change and creates no version.
      const same = agentSchema.parse(
        (await user.browser.patch(path).send({ description: described.description }).expect(200)).body,
      );
      expect(same.version).toBe(2);

      const versions = agentVersionListSchema.parse((await user.browser.get(`${path}/versions`).expect(200)).body);
      expect(versions.items.map((v) => [v.version, v.description])).toEqual([
        [2, "Reviews PRs and requests changes on failing CI."],
        [1, DESCRIPTION],
      ]);
    });

    it("rejects a stale expectedVersion with 409 so edits aren't lost", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const agent = await createAgent(user, ws.id);
      const path = `/v1/workspaces/${ws.id}/agents/${agent.id}`;
      await user.browser.patch(path).send({ description: "First edit, which wins the race." }).expect(200);
      const stale = await user.browser
        .patch(path)
        .send({ expectedVersion: 1, description: "Second edit from an old tab." })
        .expect(409);
      expect(apiErrorSchema.parse(stale.body).error.code).toBe("VERSION_CONFLICT");
    });

    it("rejects invalid input with field-level 422 errors", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const res = await user.browser
        .post(`/v1/workspaces/${ws.id}/agents`)
        .send({ name: "", description: "   " })
        .expect(422);
      const error = apiErrorSchema.parse(res.body).error;
      expect(error.code).toBe("VALIDATION_FAILED");
      expect((error.details as { path: string }[]).map((d) => d.path)).toEqual(["name", "description"]);

      // The old configuration fields are no longer accepted.
      await user.browser
        .post(`/v1/workspaces/${ws.id}/agents`)
        .send({ name: "A", description: "B", config: { tools: ["repo.read"] } })
        .expect(422);
      expect(await prisma.agent.count()).toBe(0);
    });

    it("archives, blocks edits while archived, restores, and duplicates", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const agent = await createAgent(user, ws.id);
      const path = `/v1/workspaces/${ws.id}/agents/${agent.id}`;

      const archived = agentSchema.parse((await user.browser.delete(path).expect(200)).body);
      expect(archived.status).toBe("ARCHIVED");
      expect(archived.archivedAt).not.toBeNull();
      await user.browser.delete(path).expect(200); // idempotent

      const blocked = await user.browser.patch(path).send({ name: "Nope" }).expect(409);
      expect(apiErrorSchema.parse(blocked.body).error.code).toBe("AGENT_ARCHIVED");

      const restored = agentSchema.parse((await user.browser.post(`${path}/restore`).expect(200)).body);
      expect(restored).toMatchObject({ status: "ACTIVE", archivedAt: null });

      const copy = agentSchema.parse((await user.browser.post(`${path}/duplicate`).expect(201)).body);
      expect(copy).toMatchObject({ name: "PR Reviewer (copy)", version: 1, description: DESCRIPTION });
      expect(copy.id).not.toBe(agent.id);
      const named = agentSchema.parse(
        (await user.browser.post(`${path}/duplicate`).send({ name: "Reviewer v2" }).expect(201)).body,
      );
      expect(named.name).toBe("Reviewer v2");
    });
  });

  describe("listing", () => {
    it("filters by status, searches by name, sorts, and paginates", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const base = `/v1/workspaces/${ws.id}/agents`;
      const names = ["Charlie", "alpha", "Bravo", "Delta"];
      const created = [];
      for (const name of names) created.push(await createAgent(user, ws.id, { name }));
      await user.browser.delete(`${base}/${created[3]!.id}`).expect(200);

      const list = async (query: string) =>
        agentListSchema.parse((await user.browser.get(`${base}?${query}`).expect(200)).body);

      expect((await list("")).items.map((a) => a.name)).toEqual(["Bravo", "alpha", "Charlie"]);
      expect((await list("sort=name")).items.map((a) => a.name)).toEqual(["alpha", "Bravo", "Charlie"]);
      expect((await list("status=ARCHIVED")).items.map((a) => a.name)).toEqual(["Delta"]);
      expect((await list("status=ALL")).items).toHaveLength(4);
      expect((await list("q=ALP")).items.map((a) => a.name)).toEqual(["alpha"]);

      for (const sort of ["name", "updated", "created"]) {
        const first = await list(`sort=${sort}&limit=2`);
        expect(first.items).toHaveLength(2);
        const second = await list(`sort=${sort}&limit=2&cursor=${first.nextCursor}`);
        expect(second.items).toHaveLength(1);
        expect(second.nextCursor).toBeNull();
        expect(new Set([...first.items, ...second.items].map((a) => a.id)).size).toBe(3);
      }

      const nameCursor = (await list("sort=name&limit=1")).nextCursor;
      await user.browser.get(`${base}?sort=updated&cursor=${nameCursor}`).expect(400);
      await user.browser.get(`${base}?status=DELETED`).expect(422);
    });
  });

  describe("roles", () => {
    it("lets members create and duplicate, but only edit their own agents", async () => {
      const owner = await signUp(app, "Owner");
      const admin = await signUp(app, "Admin");
      const member = await signUp(app, "Member");
      const ws = await workspaceFor(owner);
      await addMember(owner, ws.id, admin, "ADMIN");
      await addMember(owner, ws.id, member);

      const ownersAgent = await createAgent(owner, ws.id, { name: "Owner's agent" });
      const membersAgent = await createAgent(member, ws.id, { name: "Member's agent" });
      const base = `/v1/workspaces/${ws.id}/agents`;

      const asMember = agentSchema.parse((await member.browser.get(`${base}/${ownersAgent.id}`).expect(200)).body);
      expect(asMember.canEdit).toBe(false);

      for (const attempt of [
        () => member.browser.patch(`${base}/${ownersAgent.id}`).send({ name: "Hijacked" }),
        () => member.browser.delete(`${base}/${ownersAgent.id}`),
        () => member.browser.post(`${base}/${ownersAgent.id}/restore`),
      ]) {
        const res = await attempt().expect(403);
        expect(apiErrorSchema.parse(res.body).error.code).toBe("INSUFFICIENT_ROLE");
      }

      await member.browser.patch(`${base}/${membersAgent.id}`).send({ name: "Mine" }).expect(200);
      const copy = agentSchema.parse(
        (await member.browser.post(`${base}/${ownersAgent.id}/duplicate`).expect(201)).body,
      );
      expect(copy).toMatchObject({ canEdit: true, createdBy: { id: member.id } });

      await admin.browser.patch(`${base}/${membersAgent.id}`).send({ description: "Reviewed" }).expect(200);
      await admin.browser.delete(`${base}/${ownersAgent.id}`).expect(200);
    });
  });

  describe("tenant isolation", () => {
    it("hides other workspaces' agents as 404, identical to missing ones", async () => {
      const alice = await signUp(app);
      const mallory = await signUp(app);
      const aliceWs = await workspaceFor(alice, "Alice");
      const malloryWs = await workspaceFor(mallory, "Mallory");
      const secret = await createAgent(alice, aliceWs.id, { name: "Secret agent" });

      // Not a member of Alice's workspace at all.
      for (const res of [
        await mallory.browser.get(`/v1/workspaces/${aliceWs.id}/agents`),
        await mallory.browser.get(`/v1/workspaces/${aliceWs.id}/agents/${secret.id}`),
        await mallory.browser.post(`/v1/workspaces/${aliceWs.id}/agents`).send({ name: "x", description: "y" }),
      ]) {
        expect(res.status).toBe(404);
        expect(apiErrorSchema.parse(res.body).error.code).toBe("WORKSPACE_NOT_FOUND");
      }

      // Alice's agent id, addressed through Mallory's own workspace.
      const viaOwn = `/v1/workspaces/${malloryWs.id}/agents/${secret.id}`;
      for (const res of [
        await mallory.browser.get(viaOwn),
        await mallory.browser.patch(viaOwn).send({ name: "Hijacked" }),
        await mallory.browser.delete(viaOwn),
        await mallory.browser.post(`${viaOwn}/duplicate`),
        await mallory.browser.get(`${viaOwn}/versions`),
        await mallory.browser.get(`/v1/workspaces/${malloryWs.id}/agents/not-a-uuid`),
      ]) {
        expect(res.status).toBe(404);
        expect(apiErrorSchema.parse(res.body).error.code).toBe("AGENT_NOT_FOUND");
        expect(JSON.stringify(res.body)).not.toContain("Secret agent");
      }

      const list = agentListSchema.parse(
        (await mallory.browser.get(`/v1/workspaces/${malloryWs.id}/agents?status=ALL`).expect(200)).body,
      );
      expect(list.items).toEqual([]);
      expect((await prisma.agent.findUniqueOrThrow({ where: { id: secret.id } })).name).toBe("Secret agent");
    });

    it("requires a session", async () => {
      const user = await signUp(app);
      const ws = await workspaceFor(user);
      const { default: request } = await import("supertest");
      await request(app.getHttpServer()).get(`/v1/workspaces/${ws.id}/agents`).expect(401);
    });
  });
});
