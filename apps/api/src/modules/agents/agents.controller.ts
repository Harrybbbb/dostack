import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  type Agent,
  type AgentListQuery,
  agentListQuerySchema,
  type AgentVersion,
  type CreateAgentRequest,
  createAgentRequestSchema,
  type DuplicateAgentRequest,
  duplicateAgentRequestSchema,
  type Page,
  type PageQuery,
  pageQuerySchema,
  type UpdateAgentRequest,
  updateAgentRequestSchema,
} from "@agentos/contracts";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { type WorkspaceMembership, WorkspaceAccessGuard } from "../workspaces/workspace-access.guard";
import { CurrentMembership } from "../workspaces/workspace.decorators";
import { agentNotFound, AgentsService } from "./agents.service";

// A malformed agent id can't match anything: report it like a missing agent.
const agentIdPipe = new ParseUUIDPipe({ exceptionFactory: agentNotFound });

/** Agent definitions, scoped to a workspace the caller belongs to. */
@Controller("workspaces/:workspaceId/agents")
@UseGuards(WorkspaceAccessGuard)
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get()
  list(
    @CurrentMembership() membership: WorkspaceMembership,
    @Query(new ZodValidationPipe(agentListQuerySchema)) query: AgentListQuery,
  ): Promise<Page<Agent>> {
    return this.agents.list(membership, query);
  }

  @Post()
  create(
    @CurrentMembership() membership: WorkspaceMembership,
    @Body(new ZodValidationPipe(createAgentRequestSchema)) body: CreateAgentRequest,
  ): Promise<Agent> {
    return this.agents.create(membership, body);
  }

  @Get(":agentId")
  get(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("agentId", agentIdPipe) agentId: string,
  ): Promise<Agent> {
    return this.agents.get(membership, agentId);
  }

  @Patch(":agentId")
  update(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("agentId", agentIdPipe) agentId: string,
    @Body(new ZodValidationPipe(updateAgentRequestSchema)) body: UpdateAgentRequest,
  ): Promise<Agent> {
    return this.agents.update(membership, agentId, body);
  }

  /** Archives the agent (soft delete). Its versions are kept for past runs. */
  @Delete(":agentId")
  archive(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("agentId", agentIdPipe) agentId: string,
  ): Promise<Agent> {
    return this.agents.archive(membership, agentId);
  }

  @Post(":agentId/restore")
  @HttpCode(200)
  restore(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("agentId", agentIdPipe) agentId: string,
  ): Promise<Agent> {
    return this.agents.restore(membership, agentId);
  }

  @Post(":agentId/duplicate")
  duplicate(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("agentId", agentIdPipe) agentId: string,
    @Body(new ZodValidationPipe(duplicateAgentRequestSchema)) body: DuplicateAgentRequest,
  ): Promise<Agent> {
    return this.agents.duplicate(membership, agentId, body);
  }

  @Get(":agentId/versions")
  versions(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("agentId", agentIdPipe) agentId: string,
    @Query(new ZodValidationPipe(pageQuerySchema)) page: PageQuery,
  ): Promise<Page<AgentVersion>> {
    return this.agents.versions(membership, agentId, page);
  }
}
