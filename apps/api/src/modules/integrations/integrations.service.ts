import { randomBytes } from "node:crypto";
import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  type ConnectGitHubRequest,
  GOOGLE_SERVICES,
  type GoogleConnectResult,
  type GoogleService,
  googleServiceSchema,
  type Integration,
  type IntegrationProvider,
} from "@agentos/contracts";
import { z } from "zod";
import { decryptSecret, encryptSecret, type Prisma, secretHint } from "@agentos/db";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { RedisService } from "../../infrastructure/redis/redis.service";
import { AuditService } from "../audit/audit.service";
import { type WorkspaceMembership } from "../workspaces/workspace-access.guard";
import { checkGitHubToken } from "./github.client";
import {
  authorizationUrl,
  checkRefreshToken,
  exchangeCode,
  type GoogleOAuthConfig,
  pkcePair,
  revokeToken,
} from "./google.client";

type Row = Prisma.IntegrationGetPayload<{ include: { connectedBy: { select: { id: true; name: true } } } }>;

function toIntegration(row: Row): Integration {
  return {
    provider: row.provider,
    status: row.status,
    accountLogin: row.accountLogin,
    tokenHint: row.tokenHint,
    connectedBy: row.connectedBy ? { id: row.connectedBy.id, displayName: row.connectedBy.name } : null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const include = { connectedBy: { select: { id: true, name: true } } } as const;

const NAMES: Record<IntegrationProvider, string> = {
  GITHUB: "GitHub",
  GOOGLE_CALENDAR: "Google Calendar",
  GMAIL: "Gmail",
};

/** A sign-in in progress, kept in Redis until Google sends the person back (or 10 minutes pass). */
const pendingSchema = z.object({
  workspaceId: z.uuid(),
  userId: z.string().min(1),
  service: googleServiceSchema,
  verifier: z.string().min(43),
});
const STATE_TTL_SECONDS = 600;
const stateKey = (state: string) => `agentos:oauth:google:${state}`;

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(API_CONFIG) private readonly env: ApiEnv,
    private readonly redis: RedisService,
  ) {}

  async list(workspaceId: string): Promise<{ items: Integration[] }> {
    const rows = await this.prisma.integration.findMany({
      where: { workspaceId },
      include,
      orderBy: { createdAt: "asc" },
    });
    return { items: rows.map(toIntegration) };
  }

  /** Verifies the token with GitHub, then stores it encrypted (replacing any previous one). */
  async connectGitHub(membership: WorkspaceMembership, request: ConnectGitHubRequest): Promise<Integration> {
    const check = await checkGitHubToken(this.env.GITHUB_API_URL, request.token);
    if (!check.ok) throw new UnprocessableEntityException({ code: "GITHUB_TOKEN_REJECTED", message: check.reason });
    const data = {
      encryptedToken: encryptSecret(request.token, this.env.ENCRYPTION_KEY),
      tokenHint: secretHint(request.token),
      accountLogin: check.login,
      status: "CONNECTED" as const,
      connectedById: membership.userId,
      lastCheckedAt: new Date(),
    };
    const row = await this.prisma.integration.upsert({
      where: { workspaceId_provider: { workspaceId: membership.workspaceId, provider: "GITHUB" } },
      create: { workspaceId: membership.workspaceId, provider: "GITHUB", ...data },
      update: data,
      include,
    });
    await this.audit.record({
      workspaceId: membership.workspaceId,
      actorId: membership.userId,
      action: "integration.connected",
      targetType: "integration",
      targetId: "GITHUB",
      metadata: { account: check.login },
    });
    return toIntegration(row);
  }

  /** Re-checks the stored token and records whether it still works. */
  async checkGitHub(membership: WorkspaceMembership): Promise<Integration> {
    const row = await this.find(membership.workspaceId);
    let status: "CONNECTED" | "INVALID" = "INVALID";
    try {
      const check = await checkGitHubToken(
        this.env.GITHUB_API_URL,
        decryptSecret(row.encryptedToken, this.env.ENCRYPTION_KEY),
      );
      status = check.ok ? "CONNECTED" : "INVALID";
    } catch {
      status = "INVALID";
    }
    const updated = await this.prisma.integration.update({
      where: { id: row.id },
      data: { status, lastCheckedAt: new Date() },
      include,
    });
    return toIntegration(updated);
  }

  async disconnectGitHub(membership: WorkspaceMembership): Promise<void> {
    await this.disconnect(membership, "GITHUB");
  }

  // ─── Google Calendar and Gmail (ADR 0013) ────────────────────────────────

  /** The OAuth client, or null while GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET aren't set. */
  private googleConfig(): GoogleOAuthConfig | null {
    const env = this.env;
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
    return {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI ?? new URL("/v1/integrations/google/callback", env.WEB_BASE_URL).toString(),
      authUrl: env.GOOGLE_AUTH_URL,
      tokenUrl: env.GOOGLE_TOKEN_URL,
      userinfoUrl: env.GOOGLE_USERINFO_URL,
      revokeUrl: env.GOOGLE_REVOKE_URL,
    };
  }

  /**
   * Starts "Connect with Google": remembers who asked, for which workspace and service, and returns
   * Google's consent page. The PKCE verifier stays here; only its challenge goes to Google.
   */
  async authorizeGoogle(
    membership: WorkspaceMembership,
    service: GoogleService,
    email: string,
  ): Promise<{ url: string }> {
    const config = this.googleConfig();
    if (!config) {
      throw new ServiceUnavailableException({
        code: "GOOGLE_NOT_CONFIGURED",
        message: "Connecting Google isn't set up on this DoStack server yet.",
      });
    }
    const state = randomBytes(24).toString("base64url");
    const { verifier, challenge } = pkcePair();
    const pending: z.infer<typeof pendingSchema> = {
      workspaceId: membership.workspaceId,
      userId: membership.userId,
      service,
      verifier,
    };
    await this.redis.client.set(stateKey(state), JSON.stringify(pending), "EX", STATE_TTL_SECONDS);
    return { url: authorizationUrl(config, service, state, challenge, email) };
  }

  /**
   * Google sent the person back. Returns where to send them next: the service's page with a result code.
   * The state is used once; it must belong to the same signed-in person, who must still be an owner or
   * admin of the workspace.
   */
  async completeGoogle(userId: string, query: { state?: string; code?: string; error?: string }): Promise<string> {
    const web = (path: string, result: GoogleConnectResult) => {
      const url = new URL(path, this.env.WEB_BASE_URL);
      url.searchParams.set("google", result);
      return url.toString();
    };
    const config = this.googleConfig();
    if (!config) return web("/integrations", "not_configured");
    if (!query.state || query.state.length > 200) return web("/integrations", "expired");

    const raw = await this.redis.client.getdel(stateKey(query.state));
    let stored: unknown = null;
    try {
      stored = raw ? JSON.parse(raw) : null;
    } catch {
      stored = null;
    }
    const pending = stored ? pendingSchema.safeParse(stored) : null;
    if (!pending?.success || pending.data.userId !== userId) return web("/integrations", "expired");
    const { workspaceId, service, verifier } = pending.data;
    const page = `/integrations/${service}`;
    if (query.error || !query.code) return web(page, "denied");

    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true },
    });
    if (!member || (member.role !== "OWNER" && member.role !== "ADMIN")) return web("/integrations", "expired");

    const exchange = await exchangeCode(config, service, query.code, verifier);
    if (!exchange.ok) {
      this.logger.warn({ service, reason: exchange.reason }, "Google sign-in didn't complete");
      return web(page, exchange.reason);
    }
    const provider = GOOGLE_SERVICES[service];
    const data = {
      encryptedToken: encryptSecret(exchange.refreshToken, this.env.ENCRYPTION_KEY),
      tokenHint: secretHint(exchange.refreshToken),
      accountLogin: exchange.email,
      status: "CONNECTED" as const,
      connectedById: userId,
      lastCheckedAt: new Date(),
    };
    const previous = await this.prisma.integration.findUnique({
      where: { workspaceId_provider: { workspaceId, provider } },
      select: { encryptedToken: true },
    });
    await this.prisma.integration.upsert({
      where: { workspaceId_provider: { workspaceId, provider } },
      create: { workspaceId, provider, ...data },
      update: data,
    });
    // Reconnecting replaces the old grant; let Google forget it.
    if (previous) await this.revokeStored(previous.encryptedToken);
    await this.audit.record({
      workspaceId,
      actorId: userId,
      action: "integration.connected",
      targetType: "integration",
      targetId: provider,
      metadata: { account: exchange.email },
    });
    return web(page, "connected");
  }

  /** Re-checks a Google connection by asking for a fresh access token. */
  async checkGoogle(membership: WorkspaceMembership, service: GoogleService): Promise<Integration> {
    const config = this.googleConfig();
    const row = await this.find(membership.workspaceId, GOOGLE_SERVICES[service]);
    let works = false;
    if (config) {
      try {
        works = await checkRefreshToken(config, decryptSecret(row.encryptedToken, this.env.ENCRYPTION_KEY));
      } catch {
        works = false;
      }
    }
    const updated = await this.prisma.integration.update({
      where: { id: row.id },
      data: { status: works ? "CONNECTED" : "INVALID", lastCheckedAt: new Date() },
      include,
    });
    return toIntegration(updated);
  }

  async disconnectGoogle(membership: WorkspaceMembership, service: GoogleService): Promise<void> {
    await this.disconnect(membership, GOOGLE_SERVICES[service]);
  }

  private async revokeStored(encryptedToken: string): Promise<void> {
    const config = this.googleConfig();
    if (!config) return;
    try {
      await revokeToken(config, decryptSecret(encryptedToken, this.env.ENCRYPTION_KEY));
    } catch {
      // Undecryptable: nothing to revoke.
    }
  }

  private async disconnect(membership: WorkspaceMembership, provider: IntegrationProvider): Promise<void> {
    const row = await this.find(membership.workspaceId, provider);
    await this.prisma.integration.delete({ where: { id: row.id } });
    if (provider !== "GITHUB") await this.revokeStored(row.encryptedToken);
    await this.audit.record({
      workspaceId: membership.workspaceId,
      actorId: membership.userId,
      action: "integration.disconnected",
      targetType: "integration",
      targetId: provider,
    });
  }

  private async find(workspaceId: string, provider: IntegrationProvider = "GITHUB"): Promise<Row> {
    const row = await this.prisma.integration.findUnique({
      where: { workspaceId_provider: { workspaceId, provider } },
      include,
    });
    if (!row) {
      throw new NotFoundException({ code: "INTEGRATION_NOT_FOUND", message: `${NAMES[provider]} isn't connected.` });
    }
    return row;
  }
}
