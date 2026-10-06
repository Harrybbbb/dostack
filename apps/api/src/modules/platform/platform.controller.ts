import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  type AuditEntry,
  type Page,
  type PageQuery,
  pageQuerySchema,
  type ProviderStatus,
  type RuntimeSummary,
  WORKER_HEARTBEAT_KEY_PREFIX,
  workerHeartbeatSchema,
} from "@agentos/contracts";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { RedisService } from "../../infrastructure/redis/redis.service";
import { AuditService } from "../audit/audit.service";
import { RequireRole, type WorkspaceMembership, WorkspaceAccessGuard } from "../workspaces/workspace-access.guard";
import { CurrentMembership } from "../workspaces/workspace.decorators";

@Controller()
export class PlatformController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  /**
   * What the live workers can do: whether OpenAI / TypeSafe keys are
   * configured and which capabilities work. Read from worker heartbeats, so
   * it reflects the running processes, not just configuration files.
   */
  @Get("runtime")
  async runtime(): Promise<RuntimeSummary> {
    const summary: RuntimeSummary = {
      workers: 0,
      openai: false,
      typesafe: false,
      openaiStatus: "missing",
      typesafeStatus: "missing",
      capabilities: [],
    };
    // Best news wins across workers: ok > rejected > unchecked > missing.
    const rank = { missing: 0, unchecked: 1, rejected: 2, ok: 3 } as const;
    const better = (a: ProviderStatus, b: ProviderStatus | undefined) => (b && rank[b] > rank[a] ? b : a);
    const capabilities = new Set<string>();
    try {
      await this.redis.ping();
      let cursor = "0";
      do {
        const [next, keys] = await this.redis.client.scan(
          cursor,
          "MATCH",
          `${WORKER_HEARTBEAT_KEY_PREFIX}*`,
          "COUNT",
          100,
        );
        cursor = next;
        for (const value of keys.length ? await this.redis.client.mget(keys) : []) {
          const parsed = workerHeartbeatSchema.safeParse(value ? JSON.parse(value) : undefined);
          if (!parsed.success) continue;
          summary.workers += 1;
          const runtime = parsed.data.runtime;
          if (runtime?.openai) summary.openai = true;
          if (runtime?.typesafe) summary.typesafe = true;
          summary.openaiStatus = better(
            summary.openaiStatus,
            runtime?.openaiStatus ?? (runtime?.openai ? "unchecked" : undefined),
          );
          summary.typesafeStatus = better(
            summary.typesafeStatus,
            runtime?.typesafeStatus ?? (runtime?.typesafe ? "unchecked" : undefined),
          );
          for (const capability of parsed.data.runtime?.capabilities ?? []) capabilities.add(capability);
        }
      } while (cursor !== "0");
    } catch {
      // Redis down: report no workers rather than failing the page.
    }
    summary.capabilities = [...capabilities].sort();
    return summary;
  }

  /** Who did what. Owners and admins only. */
  @Get("workspaces/:workspaceId/audit")
  @UseGuards(WorkspaceAccessGuard)
  @RequireRole("OWNER", "ADMIN")
  auditLog(
    @CurrentMembership() membership: WorkspaceMembership,
    @Query(new ZodValidationPipe(pageQuerySchema)) page: PageQuery,
  ): Promise<Page<AuditEntry>> {
    return this.audit.list(membership.workspaceId, page);
  }
}
