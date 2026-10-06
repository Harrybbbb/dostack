import { PrismaClient, prismaOptions } from "@agentos/db";

/**
 * Worker integration tests use their own database (`<dev db>_worker_test`),
 * separate from the API's `_test` database, because the two suites run in
 * parallel and both truncate everything.
 */
export function workerTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env.WORKER_TEST_DATABASE_URL) return env.WORKER_TEST_DATABASE_URL;
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required for worker integration tests");
  const url = new URL(env.DATABASE_URL);
  const name = (url.pathname.replace(/^\//, "") || "agentos").replace(/(_worker)?_test$/, "");
  url.pathname = `/${name}_worker_test`;
  return url.toString();
}

export function testPrisma(): PrismaClient {
  return new PrismaClient(prismaOptions(workerTestDatabaseUrl()));
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  const db = (await prisma.$queryRawUnsafe<{ db: string }[]>("SELECT current_database() AS db"))[0]?.db ?? "";
  if (!db.endsWith("_worker_test")) throw new Error(`Refusing to truncate non-test database "${db}"`);
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "runner_actions", "runners", "approval_requests", "run_events", "tasks", "runs", "agent_versions", "agents", "workspace_members", "workspaces", "users" CASCADE',
  );
}

/** A user, workspace, and agent to attach runs to. */
export async function seedAgent(prisma: PrismaClient, description = "Helps the user with their Mac apps.") {
  const user = await prisma.user.create({
    data: { name: "Ada", email: `ada-${Date.now()}-${Math.random()}@example.com` },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Team", slug: `team-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, ownerId: user.id },
  });
  const agent = await prisma.agent.create({
    data: {
      workspaceId: workspace.id,
      name: "Desktop agent",
      sortName: "desktop agent",
      description,
      createdById: user.id,
    },
  });
  return { user, workspace, agent };
}

export async function createRun(
  prisma: PrismaClient,
  seed: Awaited<ReturnType<typeof seedAgent>>,
  objective = "Create a note about lunch",
) {
  return prisma.run.create({
    data: {
      workspaceId: seed.workspace.id,
      agentId: seed.agent.id,
      agentVersion: 1,
      objective,
      createdById: seed.user.id,
    },
  });
}
