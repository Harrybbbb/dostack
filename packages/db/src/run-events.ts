import { type Prisma, type PrismaClient } from "./generated/prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

export interface AppendRunEvent {
  runId: string;
  workspaceId: string;
  taskId?: string | null;
  type: string;
  payload?: Record<string, unknown>;
}

export interface AppendedRunEvent {
  sequence: number;
  type: string;
  taskId: string | null;
  payload: Record<string, unknown>;
  createdAt: Date;
}

/**
 * Appends an event with the run's next sequence number. The counter bump and
 * the insert share a transaction, so sequences are gap-free and ordered even
 * when the API and the worker write concurrently. Callers publish the returned
 * event to Redis after their own transaction commits.
 */
export async function appendRunEvent(db: Db, event: AppendRunEvent): Promise<AppendedRunEvent> {
  const write = async (tx: Prisma.TransactionClient) => {
    const [row] = await tx.$queryRaw<{ sequence: number }[]>`
      UPDATE "runs" SET "nextSequence" = "nextSequence" + 1 WHERE "id" = ${event.runId}::uuid
      RETURNING "nextSequence" - 1 AS "sequence"`;
    if (!row) throw new Error("appendRunEvent: run not found");
    const created = await tx.runEvent.create({
      data: {
        runId: event.runId,
        workspaceId: event.workspaceId,
        taskId: event.taskId ?? null,
        sequence: row.sequence,
        type: event.type,
        payload: (event.payload ?? {}) as Prisma.InputJsonValue,
      },
    });
    return {
      sequence: created.sequence,
      type: created.type,
      taskId: created.taskId,
      payload: created.payload as Record<string, unknown>,
      createdAt: created.createdAt,
    };
  };
  return "$transaction" in db ? db.$transaction(write) : write(db);
}

/**
 * Locks a run row for the rest of the transaction. The worker parking a run
 * for approval and the API resolving its approvals both take this lock first,
 * so neither can act on a stale view of the other (no run left waiting on an
 * approval that was already decided).
 */
export async function lockRun(tx: Prisma.TransactionClient, runId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "runs" WHERE "id" = ${runId}::uuid FOR UPDATE`;
}

/** Atomically adds token usage for one provider to the run's usage JSON. */
export async function addRunUsage(
  db: Db,
  runId: string,
  provider: "openai" | "typesafe",
  usage: { input: number; output: number },
): Promise<void> {
  if (!usage.input && !usage.output) return;
  await db.$executeRaw`
    UPDATE "runs" SET "usage" = "usage" || jsonb_build_object(
      ${provider}::text,
      jsonb_build_object(
        'input', COALESCE(("usage" -> ${provider}::text ->> 'input')::int, 0) + ${usage.input}::int,
        'output', COALESCE(("usage" -> ${provider}::text ->> 'output')::int, 0) + ${usage.output}::int
      )
    ) WHERE "id" = ${runId}::uuid`;
}
