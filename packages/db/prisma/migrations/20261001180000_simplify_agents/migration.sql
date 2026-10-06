-- Agents become a name + description (ADR 0005). Keeps existing rows: versions
-- are renamed in place and take the agent's current description.

-- Version history: agent_config_versions -> agent_versions (description only)
ALTER TABLE "agent_config_versions" RENAME TO "agent_versions";
ALTER TABLE "agent_versions" RENAME CONSTRAINT "agent_config_versions_pkey" TO "agent_versions_pkey";
ALTER TABLE "agent_versions" RENAME CONSTRAINT "agent_config_versions_agentId_fkey" TO "agent_versions_agentId_fkey";
ALTER TABLE "agent_versions" RENAME CONSTRAINT "agent_config_versions_createdById_fkey" TO "agent_versions_createdById_fkey";
ALTER INDEX "agent_config_versions_agentId_version_key" RENAME TO "agent_versions_agentId_version_key";

ALTER TABLE "agent_versions" ADD COLUMN "description" TEXT NOT NULL DEFAULT '';
UPDATE "agent_versions" AS v SET "description" = a."description" FROM "agents" AS a WHERE a."id" = v."agentId";
ALTER TABLE "agent_versions" ALTER COLUMN "description" DROP DEFAULT;
ALTER TABLE "agent_versions" DROP COLUMN "instructions", DROP COLUMN "config", DROP COLUMN "changes";

-- Agents: no instructions or config; description is required (no default)
ALTER TABLE "agents" DROP COLUMN "instructions", DROP COLUMN "config";
ALTER TABLE "agents" ALTER COLUMN "description" DROP DEFAULT;
