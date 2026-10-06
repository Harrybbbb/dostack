import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res, UseGuards } from "@nestjs/common";
import {
  type ConnectGitHubRequest,
  connectGitHubRequestSchema,
  type GoogleAuthorizeResponse,
  type GoogleService,
  googleServiceSchema,
  type Integration,
} from "@agentos/contracts";
import { type Response } from "express";
import { z } from "zod";
import { type AuthContext, CurrentAuth } from "../auth/auth.decorators";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { RequireRole, type WorkspaceMembership, WorkspaceAccessGuard } from "../workspaces/workspace-access.guard";
import { CurrentMembership } from "../workspaces/workspace.decorators";
import { IntegrationsService } from "./integrations.service";

/** Members can see what's connected; only owners and admins connect or disconnect. */
@Controller("workspaces/:workspaceId/integrations")
@UseGuards(WorkspaceAccessGuard)
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get()
  list(@CurrentMembership() membership: WorkspaceMembership): Promise<{ items: Integration[] }> {
    return this.integrations.list(membership.workspaceId);
  }

  @Put("github")
  @RequireRole("OWNER", "ADMIN")
  connect(
    @CurrentMembership() membership: WorkspaceMembership,
    @Body(new ZodValidationPipe(connectGitHubRequestSchema)) body: ConnectGitHubRequest,
  ): Promise<Integration> {
    return this.integrations.connectGitHub(membership, body);
  }

  @Post("github/check")
  @HttpCode(200)
  @RequireRole("OWNER", "ADMIN")
  check(@CurrentMembership() membership: WorkspaceMembership): Promise<Integration> {
    return this.integrations.checkGitHub(membership);
  }

  @Delete("github")
  @HttpCode(204)
  @RequireRole("OWNER", "ADMIN")
  async disconnect(@CurrentMembership() membership: WorkspaceMembership): Promise<void> {
    await this.integrations.disconnectGitHub(membership);
  }

  // ─── Google Calendar and Gmail (ADR 0013) ────────────────────────────────

  /** Returns Google's consent page for this service; the browser goes there and comes back to the callback. */
  @Post(":service/authorize")
  @HttpCode(200)
  @RequireRole("OWNER", "ADMIN")
  authorizeGoogle(
    @CurrentMembership() membership: WorkspaceMembership,
    @CurrentAuth() auth: AuthContext,
    @Param("service", new ZodValidationPipe(googleServiceSchema)) service: GoogleService,
  ): Promise<GoogleAuthorizeResponse> {
    return this.integrations.authorizeGoogle(membership, service, auth.user.email);
  }

  @Post(":service/check")
  @HttpCode(200)
  @RequireRole("OWNER", "ADMIN")
  checkGoogle(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("service", new ZodValidationPipe(googleServiceSchema)) service: GoogleService,
  ): Promise<Integration> {
    return this.integrations.checkGoogle(membership, service);
  }

  @Delete(":service")
  @HttpCode(204)
  @RequireRole("OWNER", "ADMIN")
  async disconnectGoogle(
    @CurrentMembership() membership: WorkspaceMembership,
    @Param("service", new ZodValidationPipe(googleServiceSchema)) service: GoogleService,
  ): Promise<void> {
    await this.integrations.disconnectGoogle(membership, service);
  }
}

const callbackQuerySchema = z.object({
  state: z.string().max(200).optional(),
  code: z.string().max(2_000).optional(),
  error: z.string().max(200).optional(),
});

/**
 * Where Google sends people back after they sign in (the redirect URI registered on the OAuth client:
 * WEB_BASE_URL + /v1/integrations/google/callback). Always answers with a redirect to the web app.
 */
@Controller("integrations/google")
export class GoogleCallbackController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get("callback")
  async callback(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(callbackQuerySchema)) query: z.infer<typeof callbackQuerySchema>,
    @Res() res: Response,
  ): Promise<void> {
    res.redirect(302, await this.integrations.completeGoogle(auth.user.id, query));
  }
}
