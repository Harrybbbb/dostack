import { Injectable, Logger } from "@nestjs/common";
import { type AuditEntry, type Page, type PageQuery } from "@agentos/contracts";
import { type Prisma } from "@agentos/db";
import { decodeCursor, toPage } from "../../common/pagination";
import { PrismaService } from "../../infrastructure/database/prisma.service";

export interface AuditRecord {
  workspaceId: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Append-only record of who did what in a workspace. Recording never fails
 * the action that triggered it; metadata must never contain secrets.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditRecord): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          workspaceId: entry.workspaceId,
          actorId: entry.actorId,
          action: entry.action,
          targetType: entry.targetType,
          targetId: entry.targetId ?? null,
          metadata: (entry.metadata ?? {}) as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      this.logger.error({ err: error, action: entry.action }, "Failed to write audit entry");
    }
  }

  async list(workspaceId: string, page: PageQuery): Promise<Page<AuditEntry>> {
    const cursor = page.cursor ? decodeCursor(page.cursor) : undefined;
    const rows = await this.prisma.auditLog.findMany({
      where: {
        workspaceId,
        ...(cursor && {
          OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
        }),
      },
      include: { actor: { select: { id: true, name: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    return toPage(
      rows,
      page.limit,
      (row) => ({ createdAt: row.createdAt, id: row.id }),
      (row) => ({
        id: row.id,
        actor: row.actor ? { id: row.actor.id, displayName: row.actor.name } : null,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        metadata: (row.metadata ?? {}) as Record<string, unknown>,
        createdAt: row.createdAt.toISOString(),
      }),
    );
  }
}
