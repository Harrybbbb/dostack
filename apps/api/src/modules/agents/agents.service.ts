import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import {
  type Agent,
  type AgentListQuery,
  type AgentVersion,
  type CreateAgentRequest,
  type DuplicateAgentRequest,
  type Page,
  type PageQuery,
  type UpdateAgentRequest,
} from "@agentos/contracts";
import { Prisma } from "@agentos/db";
import { decodeSortCursor, encodeSortCursor, invalidCursor } from "../../common/pagination";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { type WorkspaceMembership } from "../workspaces/workspace-access.guard";
import { AuditService } from "../audit/audit.service";
import { canEditAgent } from "./agent-policy";

const actorSelect = { select: { id: true, name: true } } as const;
const agentInclude = { createdBy: actorSelect } as const;
type AgentRow = Prisma.AgentGetPayload<{ include: typeof agentInclude }>;

const NAME_MAX = 80;

export function agentNotFound(): NotFoundException {
  return new NotFoundException({ code: "AGENT_NOT_FOUND", message: "Agent not found." });
}

function versionConflict(): ConflictException {
  return new ConflictException({
    code: "VERSION_CONFLICT",
    message: "Someone saved a newer version of this agent. Reload it and apply your changes again.",
  });
}

/** Keyset ordering and the matching "after cursor" filter for each sort. */
function ordering(query: AgentListQuery): {
  orderBy: Prisma.AgentOrderByWithRelationInput[];
  after: Prisma.AgentWhereInput | undefined;
  keyOf: (row: AgentRow) => string;
} {
  const cursor = query.cursor ? decodeSortCursor(query.cursor, query.sort) : undefined;
  if (query.sort === "name") {
    return {
      orderBy: [{ sortName: "asc" }, { id: "asc" }],
      after: cursor && { OR: [{ sortName: { gt: cursor.key } }, { sortName: cursor.key, id: { gt: cursor.id } }] },
      keyOf: (row) => row.sortName,
    };
  }
  const field = query.sort === "created" ? "createdAt" : "updatedAt";
  const at = cursor ? new Date(cursor.key) : undefined;
  if (at && Number.isNaN(at.getTime())) throw invalidCursor();
  return {
    orderBy: [{ [field]: "desc" }, { id: "desc" }],
    after: at && cursor && { OR: [{ [field]: { lt: at } }, { [field]: at, id: { lt: cursor.id } }] },
    keyOf: (row) => row[field].toISOString(),
  };
}

@Injectable()
export class AgentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private log(membership: WorkspaceMembership, action: string, agent: { id: string; name: string }, metadata = {}) {
    return this.audit.record({
      workspaceId: membership.workspaceId,
      actorId: membership.userId,
      action,
      targetType: "agent",
      targetId: agent.id,
      metadata: { name: agent.name, ...metadata },
    });
  }

  async list(membership: WorkspaceMembership, query: AgentListQuery): Promise<Page<Agent>> {
    const { orderBy, after, keyOf } = ordering(query);
    const rows = await this.prisma.agent.findMany({
      where: {
        workspaceId: membership.workspaceId,
        ...(query.status !== "ALL" && { status: query.status }),
        ...(query.q && { name: { contains: query.q, mode: "insensitive" } }),
        ...after,
      },
      include: agentInclude,
      orderBy,
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const page = hasMore ? rows.slice(0, query.limit) : rows;
    const last = page.at(-1);
    return {
      items: page.map((row) => toAgent(row, membership)),
      nextCursor: hasMore && last ? encodeSortCursor(query.sort, keyOf(last), last.id) : null,
    };
  }

  async get(membership: WorkspaceMembership, agentId: string): Promise<Agent> {
    return toAgent(await this.find(membership, agentId), membership);
  }

  async create(membership: WorkspaceMembership, request: CreateAgentRequest): Promise<Agent> {
    const row = await this.createWithFirstVersion(membership, request);
    await this.log(membership, "agent.created", row);
    return toAgent(row, membership);
  }

  async update(membership: WorkspaceMembership, agentId: string, request: UpdateAgentRequest): Promise<Agent> {
    const agent = await this.findEditable(membership, agentId);
    if (agent.status === "ARCHIVED") {
      throw new ConflictException({ code: "AGENT_ARCHIVED", message: "Restore this agent before editing it." });
    }
    if (request.expectedVersion !== undefined && request.expectedVersion !== agent.currentVersion) {
      throw versionConflict();
    }

    const description = request.description ?? agent.description;
    const changed = description !== agent.description;
    const version = changed ? agent.currentVersion + 1 : agent.currentVersion;

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // The version predicate makes concurrent saves serialise: the loser updates nothing.
        const { count } = await tx.agent.updateMany({
          where: { id: agent.id, currentVersion: agent.currentVersion, status: "ACTIVE" },
          data: {
            name: request.name,
            sortName: request.name === undefined ? undefined : sortName(request.name),
            description,
            currentVersion: version,
          },
        });
        if (count === 0) throw versionConflict();
        if (changed) {
          await tx.agentVersion.create({
            data: { agentId: agent.id, version, description, createdById: membership.userId },
          });
        }
        return tx.agent.findUniqueOrThrow({ where: { id: agent.id }, include: agentInclude });
      });
      await this.log(membership, "agent.updated", row, { version: row.currentVersion });
      return toAgent(row, membership);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw versionConflict();
      throw error;
    }
  }

  /** Archives (soft-deletes) an agent. Idempotent; past runs keep referencing it. */
  async archive(membership: WorkspaceMembership, agentId: string): Promise<Agent> {
    const agent = await this.findEditable(membership, agentId);
    if (agent.status === "ARCHIVED") return toAgent(agent, membership);
    const row = await this.prisma.agent.update({
      where: { id: agent.id },
      data: { status: "ARCHIVED", archivedAt: new Date() },
      include: agentInclude,
    });
    await this.log(membership, "agent.archived", row);
    return toAgent(row, membership);
  }

  async restore(membership: WorkspaceMembership, agentId: string): Promise<Agent> {
    const agent = await this.findEditable(membership, agentId);
    if (agent.status === "ACTIVE") return toAgent(agent, membership);
    const row = await this.prisma.agent.update({
      where: { id: agent.id },
      data: { status: "ACTIVE", archivedAt: null },
      include: agentInclude,
    });
    await this.log(membership, "agent.restored", row);
    return toAgent(row, membership);
  }

  /** Copies an agent into a new agent owned by the caller. Any member may duplicate. */
  async duplicate(membership: WorkspaceMembership, agentId: string, request: DuplicateAgentRequest): Promise<Agent> {
    const source = await this.find(membership, agentId);
    const suffix = " (copy)";
    const row = await this.createWithFirstVersion(membership, {
      name: request.name ?? `${source.name.slice(0, NAME_MAX - suffix.length)}${suffix}`,
      description: source.description,
    });
    await this.log(membership, "agent.duplicated", row, { from: source.id });
    return toAgent(row, membership);
  }

  async versions(membership: WorkspaceMembership, agentId: string, page: PageQuery): Promise<Page<AgentVersion>> {
    const agent = await this.find(membership, agentId);
    const cursor = page.cursor ? decodeSortCursor(page.cursor, "version") : undefined;
    const before = cursor ? Number(cursor.key) : undefined;
    if (before !== undefined && !Number.isInteger(before)) throw invalidCursor();
    const rows = await this.prisma.agentVersion.findMany({
      where: { agentId: agent.id, ...(before !== undefined && { version: { lt: before } }) },
      include: { createdBy: actorSelect },
      orderBy: { version: "desc" },
      take: page.limit + 1,
    });
    const hasMore = rows.length > page.limit;
    const items = hasMore ? rows.slice(0, page.limit) : rows;
    const last = items.at(-1);
    return {
      items: items.map((row) => ({
        version: row.version,
        description: row.description,
        createdBy: row.createdBy ? { id: row.createdBy.id, displayName: row.createdBy.name } : null,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: hasMore && last ? encodeSortCursor("version", String(last.version), last.id) : null,
    };
  }

  private createWithFirstVersion(membership: WorkspaceMembership, request: CreateAgentRequest): Promise<AgentRow> {
    return this.prisma.agent.create({
      data: {
        workspaceId: membership.workspaceId,
        name: request.name,
        sortName: sortName(request.name),
        description: request.description,
        createdById: membership.userId,
        versions: {
          create: { version: 1, description: request.description, createdById: membership.userId },
        },
      },
      include: agentInclude,
    });
  }

  /** Scoped to the caller's workspace: another workspace's agent id is indistinguishable from a missing one. */
  private async find(membership: WorkspaceMembership, agentId: string): Promise<AgentRow> {
    const agent = await this.prisma.agent.findFirst({
      where: { id: agentId, workspaceId: membership.workspaceId },
      include: agentInclude,
    });
    if (!agent) throw agentNotFound();
    return agent;
  }

  private async findEditable(membership: WorkspaceMembership, agentId: string): Promise<AgentRow> {
    const agent = await this.find(membership, agentId);
    if (!canEditAgent(membership, agent.createdById)) {
      throw new ForbiddenException({
        code: "INSUFFICIENT_ROLE",
        message: "Only the agent's creator and workspace admins or owners can change it.",
      });
    }
    return agent;
  }
}

function sortName(name: string): string {
  return name.toLocaleLowerCase("en");
}

function toAgent(row: AgentRow, membership: WorkspaceMembership): Agent {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    status: row.status,
    version: row.currentVersion,
    createdBy: row.createdBy ? { id: row.createdBy.id, displayName: row.createdBy.name } : null,
    canEdit: canEditAgent(membership, row.createdById),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}
