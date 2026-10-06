import { apiErrorSchema, workspaceListSchema, workspaceMemberListSchema, workspaceSchema } from "@agentos/contracts";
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

describe.runIf(integrationEnabled)("workspaces and tenant isolation", () => {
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

  async function createWorkspace(user: TestUser, name: string, slug?: string) {
    const res = await user.browser.post("/v1/workspaces").send({ name, slug }).expect(201);
    return workspaceSchema.parse(res.body);
  }

  it("creates a workspace with the caller as owner and derives a unique slug", async () => {
    const user = await signUp(app);
    const a = await createWorkspace(user, "Acme Robotics");
    const b = await createWorkspace(user, "Acme Robotics");
    expect(a).toMatchObject({ slug: "acme-robotics", role: "OWNER" });
    expect(b.slug).toMatch(/^acme-robotics-[0-9a-f]{6}$/);
  });

  it("returns 409 for an explicit slug that is taken and 422 for invalid input", async () => {
    const user = await signUp(app);
    await createWorkspace(user, "One", "taken-slug");
    const conflict = await user.browser.post("/v1/workspaces").send({ name: "Two", slug: "taken-slug" }).expect(409);
    expect(apiErrorSchema.parse(conflict.body).error.code).toBe("SLUG_TAKEN");

    const invalid = await user.browser.post("/v1/workspaces").send({ name: "", slug: "Bad Slug" }).expect(422);
    const error = apiErrorSchema.parse(invalid.body).error;
    expect(error.code).toBe("VALIDATION_FAILED");
    expect(JSON.stringify(error.details)).toContain("slug");
  });

  it("paginates the workspace list with a cursor", async () => {
    const user = await signUp(app);
    for (const name of ["Two", "Three", "Four"]) await createWorkspace(user, name);
    const first = workspaceListSchema.parse((await user.browser.get("/v1/workspaces?limit=2").expect(200)).body);
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = workspaceListSchema.parse(
      (await user.browser.get(`/v1/workspaces?limit=2&cursor=${first.nextCursor}`).expect(200)).body,
    );
    expect(second.items).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items].map((w) => w.id);
    expect(new Set(ids).size).toBe(4);

    await user.browser.get("/v1/workspaces?cursor=garbage").expect(400);
    await user.browser.get("/v1/workspaces?limit=1000").expect(422);
  });

  describe("cross-workspace access fails safely", () => {
    it("hides other tenants' workspaces as 404, identical to a missing one", async () => {
      const alice = await signUp(app);
      const mallory = await signUp(app);
      const secret = await createWorkspace(alice, "Secret Project");

      const probes = [
        `/v1/workspaces/${secret.id}`,
        `/v1/workspaces/${secret.id}/members`,
        "/v1/workspaces/00000000-0000-4000-8000-000000000000",
        "/v1/workspaces/not-a-uuid",
      ];
      for (const path of probes) {
        const res = await mallory.browser.get(path).expect(404);
        expect(apiErrorSchema.parse(res.body).error.code).toBe("WORKSPACE_NOT_FOUND");
        expect(JSON.stringify(res.body)).not.toContain("Secret Project");
      }

      await mallory.browser.post(`/v1/workspaces/${secret.id}/members`).send({ email: mallory.email }).expect(404);
      const list = workspaceListSchema.parse((await mallory.browser.get("/v1/workspaces").expect(200)).body);
      expect(list.items.map((w) => w.id)).not.toContain(secret.id);
    });
  });

  describe("membership and roles", () => {
    it("lets an owner add an admin, and the admin add members but not admins", async () => {
      const owner = await signUp(app, "Owner");
      const admin = await signUp(app, "Admin");
      const member = await signUp(app, "Member");
      const other = await signUp(app, "Other");
      const ws = await createWorkspace(owner, "Team");

      await owner.browser
        .post(`/v1/workspaces/${ws.id}/members`)
        .send({ email: admin.email, role: "ADMIN" })
        .expect(201);
      await admin.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);

      const denied = await admin.browser
        .post(`/v1/workspaces/${ws.id}/members`)
        .send({ email: other.email, role: "ADMIN" })
        .expect(403);
      expect(apiErrorSchema.parse(denied.body).error.code).toBe("INSUFFICIENT_ROLE");

      await member.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: other.email }).expect(403);

      const members = workspaceMemberListSchema.parse(
        (await member.browser.get(`/v1/workspaces/${ws.id}/members`).expect(200)).body,
      );
      expect(members.items.map((m) => [m.displayName, m.role])).toEqual([
        ["Owner", "OWNER"],
        ["Admin", "ADMIN"],
        ["Member", "MEMBER"],
      ]);

      // The member now sees the shared workspace with their own role.
      const view = workspaceSchema.parse((await member.browser.get(`/v1/workspaces/${ws.id}`).expect(200)).body);
      expect(view.role).toBe("MEMBER");
    });

    it("rejects unknown emails, duplicates, and OWNER grants", async () => {
      const owner = await signUp(app);
      const member = await signUp(app);
      const ws = await createWorkspace(owner, "Team");

      const unknown = await owner.browser
        .post(`/v1/workspaces/${ws.id}/members`)
        .send({ email: "nobody@example.com" })
        .expect(422);
      expect(apiErrorSchema.parse(unknown.body).error.code).toBe("USER_NOT_FOUND");

      await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);
      await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(409);
      await owner.browser
        .post(`/v1/workspaces/${ws.id}/members`)
        .send({ email: member.email, role: "OWNER" })
        .expect(422);
    });

    it("only lets the owner change roles, and never the owner's own", async () => {
      const owner = await signUp(app);
      const admin = await signUp(app);
      const member = await signUp(app);
      const ws = await createWorkspace(owner, "Team");
      await owner.browser
        .post(`/v1/workspaces/${ws.id}/members`)
        .send({ email: admin.email, role: "ADMIN" })
        .expect(201);
      await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: member.email }).expect(201);

      await admin.browser.patch(`/v1/workspaces/${ws.id}/members/${member.id}`).send({ role: "ADMIN" }).expect(403);
      const promoted = await owner.browser
        .patch(`/v1/workspaces/${ws.id}/members/${member.id}`)
        .send({ role: "ADMIN" })
        .expect(200);
      expect(promoted.body.role).toBe("ADMIN");
      await owner.browser.patch(`/v1/workspaces/${ws.id}/members/${owner.id}`).send({ role: "MEMBER" }).expect(403);
    });

    it("lets only the owner allow agents to run Mac scripts without asking, and audits it", async () => {
      const owner = await signUp(app);
      const admin = await signUp(app);
      const ws = await createWorkspace(owner, "Team");
      expect(ws.autoApproveScripts).toBe(false);
      await owner.browser
        .post(`/v1/workspaces/${ws.id}/members`)
        .send({ email: admin.email, role: "ADMIN" })
        .expect(201);

      await admin.browser.patch(`/v1/workspaces/${ws.id}`).send({ autoApproveScripts: true }).expect(403);
      await owner.browser.patch(`/v1/workspaces/${ws.id}`).send({ autoApproveScripts: "yes" }).expect(422);
      await owner.browser.patch(`/v1/workspaces/${ws.id}`).send({ name: "Renamed" }).expect(422);
      const updated = workspaceSchema.parse(
        (await owner.browser.patch(`/v1/workspaces/${ws.id}`).send({ autoApproveScripts: true }).expect(200)).body,
      );
      expect(updated.autoApproveScripts).toBe(true);
      const seen = workspaceSchema.parse((await admin.browser.get(`/v1/workspaces/${ws.id}`).expect(200)).body);
      expect(seen.autoApproveScripts).toBe(true);
      const audit = await prisma.auditLog.findFirst({
        where: { workspaceId: ws.id, action: "workspace.settings_changed" },
      });
      expect(audit?.metadata).toEqual({ autoApproveScripts: true });
    });

    it("lets members leave, admins remove members, and nobody remove the owner", async () => {
      const owner = await signUp(app);
      const admin = await signUp(app);
      const m1 = await signUp(app);
      const m2 = await signUp(app);
      const ws = await createWorkspace(owner, "Team");
      for (const [u, role] of [
        [admin, "ADMIN"],
        [m1, "MEMBER"],
        [m2, "MEMBER"],
      ] as const) {
        await owner.browser.post(`/v1/workspaces/${ws.id}/members`).send({ email: u.email, role }).expect(201);
      }

      await m1.browser.delete(`/v1/workspaces/${ws.id}/members/${m2.id}`).expect(403);
      await m1.browser.delete(`/v1/workspaces/${ws.id}/members/${m1.id}`).expect(204);
      await m1.browser.get(`/v1/workspaces/${ws.id}`).expect(404);

      await admin.browser.delete(`/v1/workspaces/${ws.id}/members/${m2.id}`).expect(204);
      await admin.browser.delete(`/v1/workspaces/${ws.id}/members/${owner.id}`).expect(403);
      await owner.browser.delete(`/v1/workspaces/${ws.id}/members/${owner.id}`).expect(403);
      await owner.browser.delete(`/v1/workspaces/${ws.id}/members/not-a-uuid`).expect(404);
    });
  });
});
