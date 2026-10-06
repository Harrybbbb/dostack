import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  type Approval,
  type ApprovalListQuery,
  approvalListQuerySchema,
  type Page,
  type ResolveApprovalRequest,
  resolveApprovalRequestSchema,
} from "@agentos/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { type WorkspaceMembership, WorkspaceAccessGuard } from "../workspaces/workspace-access.guard";
import { CurrentMembership } from "../workspaces/workspace.decorators";
import { ApprovalsService } from "./approvals.service";

const approvalIdPipe = new ParseUUIDPipe({
  exceptionFactory: () => new NotFoundException({ code: "APPROVAL_NOT_FOUND", message: "Approval not found." }),
});
const listQuerySchema = approvalListQuerySchema.extend({ runId: z.uuid().optional() });

@Controller("workspaces/:workspaceId/approvals")
@UseGuards(WorkspaceAccessGuard)
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  list(
    @CurrentMembership() membership: WorkspaceMembership,
    @Query(new ZodValidationPipe(listQuerySchema)) query: ApprovalListQuery & { runId?: string },
  ): Promise<Page<Approval>> {
    return this.approvals.list(membership, query);
  }

  @Post(":approvalId/approve")
  @HttpCode(200)
  approve(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("approvalId", approvalIdPipe) approvalId: string,
    @Body(new ZodValidationPipe(resolveApprovalRequestSchema)) body: ResolveApprovalRequest,
  ): Promise<Approval> {
    return this.approvals.approve(membership, approvalId, body);
  }

  @Post(":approvalId/reject")
  @HttpCode(200)
  reject(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("approvalId", approvalIdPipe) approvalId: string,
    @Body(new ZodValidationPipe(resolveApprovalRequestSchema)) body: ResolveApprovalRequest,
  ): Promise<Approval> {
    return this.approvals.reject(membership, approvalId, body);
  }
}
