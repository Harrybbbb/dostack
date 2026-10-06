-- CreateEnum
CREATE TYPE "RunMessageSource" AS ENUM ('TYPED', 'VOICE');

-- CreateEnum
CREATE TYPE "MemoryKind" AS ENUM ('PREFERENCE', 'FACT', 'INSTRUCTION');

-- AlterTable
ALTER TABLE "runs" ADD COLUMN     "memoryProcessedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "run_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspaceId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "authorId" UUID,
    "text" TEXT NOT NULL,
    "source" "RunMessageSource" NOT NULL DEFAULT 'TYPED',
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "run_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_memories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "agentId" UUID,
    "sourceRunId" UUID,
    "kind" "MemoryKind" NOT NULL,
    "subject" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" DOUBLE PRECISION[],
    "embeddingModel" TEXT,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_memories_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "run_messages_runId_createdAt_idx" ON "run_messages"("runId", "createdAt");

-- CreateIndex
CREATE INDEX "agent_memories_workspaceId_userId_updatedAt_idx" ON "agent_memories"("workspaceId", "userId", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "agent_memories_workspaceId_userId_subject_key" ON "agent_memories"("workspaceId", "userId", "subject");

-- CreateIndex
CREATE INDEX "runs_workspaceId_createdById_finishedAt_idx" ON "runs"("workspaceId", "createdById", "finishedAt" DESC);

-- AddForeignKey
ALTER TABLE "run_messages" ADD CONSTRAINT "run_messages_runId_fkey" FOREIGN KEY ("runId") REFERENCES "runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "run_messages" ADD CONSTRAINT "run_messages_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "agents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_memories" ADD CONSTRAINT "agent_memories_sourceRunId_fkey" FOREIGN KEY ("sourceRunId") REFERENCES "runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
