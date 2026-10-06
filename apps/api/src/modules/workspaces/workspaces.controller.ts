import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  type AddMemberRequest,
  addMemberRequestSchema,
  type CreateWorkspaceRequest,
  createWorkspaceRequestSchema,
  type Page,
  type PageQuery,
  pageQuerySchema,
  type UpdateMemberRequest,
  updateMemberRequestSchema,
  type UpdateWorkspaceRequest,
  updateWorkspaceRequestSchema,
  type Workspace,
  type WorkspaceMember,
} from "@agentos/contracts";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { type AuthContext, CurrentAuth } from "../auth/auth.decorators";
import { RequireRole, type WorkspaceMembership, WorkspaceAccessGuard } from "./workspace-access.guard";
import { CurrentMembership } from "./workspace.decorators";
import { WorkspacesService } from "./workspaces.service";

// A malformed member id can't match anyone: report it as not found, like a missing member.
const memberIdPipe = new ParseUUIDPipe({
  exceptionFactory: () => new NotFoundException({ code: "MEMBER_NOT_FOUND", message: "Member not found." }),
});

@Controller("workspaces")
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(pageQuerySchema)) page: PageQuery,
  ): Promise<Page<Workspace>> {
    return this.workspaces.listForUser(auth.user.id, page);
  }

  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createWorkspaceRequestSchema)) body: CreateWorkspaceRequest,
  ): Promise<Workspace> {
    return this.workspaces.create(auth.user.id, body);
  }

  @Get(":workspaceId")
  @UseGuards(WorkspaceAccessGuard)
  get(@CurrentMembership() membership: WorkspaceMembership): Promise<Workspace> {
    return this.workspaces.get(membership);
  }

  /** Owner-only settings (e.g. whether agents may run Mac scripts without asking). */
  @Patch(":workspaceId")
  @UseGuards(WorkspaceAccessGuard)
  @RequireRole("OWNER")
  update(
    @CurrentMembership() membership: WorkspaceMembership,
    @Body(new ZodValidationPipe(updateWorkspaceRequestSchema)) body: UpdateWorkspaceRequest,
  ): Promise<Workspace> {
    return this.workspaces.update(membership, body);
  }

  @Get(":workspaceId/members")
  @UseGuards(WorkspaceAccessGuard)
  listMembers(
    @CurrentMembership() membership: WorkspaceMembership,
    @Query(new ZodValidationPipe(pageQuerySchema)) page: PageQuery,
  ): Promise<Page<WorkspaceMember>> {
    return this.workspaces.listMembers(membership.workspaceId, page);
  }

  @Post(":workspaceId/members")
  @UseGuards(WorkspaceAccessGuard)
  @RequireRole("OWNER", "ADMIN")
  addMember(
    @CurrentMembership() membership: WorkspaceMembership,
    @Body(new ZodValidationPipe(addMemberRequestSchema)) body: AddMemberRequest,
  ): Promise<WorkspaceMember> {
    return this.workspaces.addMember(membership, body);
  }

  @Patch(":workspaceId/members/:userId")
  @UseGuards(WorkspaceAccessGuard)
  @RequireRole("OWNER")
  updateMember(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("userId", memberIdPipe) userId: string,
    @Body(new ZodValidationPipe(updateMemberRequestSchema)) body: UpdateMemberRequest,
  ): Promise<WorkspaceMember> {
    return this.workspaces.updateMember(membership, userId, body);
  }

  /** Removes a member, or lets the caller leave when `userId` is their own. */
  @Delete(":workspaceId/members/:userId")
  @HttpCode(204)
  @UseGuards(WorkspaceAccessGuard)
  async removeMember(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("userId", memberIdPipe) userId: string,
  ): Promise<void> {
    await this.workspaces.removeMember(membership, userId);
  }
}
