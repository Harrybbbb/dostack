import { Injectable, NotFoundException } from "@nestjs/common";
import { CLI_USER_AGENT_PREFIX, type Me, type Page, type PageQuery, type SessionInfo } from "@agentos/contracts";
import { decodeCursor, toPage } from "../../common/pagination";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { type AuthContext } from "../auth/auth.decorators";

export function sessionClient(userAgent: string | null): SessionInfo["client"] {
  if (!userAgent) return "unknown";
  return userAgent.startsWith(CLI_USER_AGENT_PREFIX) ? "cli" : "web";
}

@Injectable()
export class MeService {
  constructor(private readonly prisma: PrismaService) {}

  me(auth: AuthContext): Me {
    return {
      id: auth.user.id,
      email: auth.user.email,
      displayName: auth.user.name,
      createdAt: auth.user.createdAt.toISOString(),
    };
  }

  /** Active (unexpired) sessions, newest first. Tokens are never returned. */
  async listSessions(auth: AuthContext, page: PageQuery): Promise<Page<SessionInfo>> {
    const cursor = page.cursor ? decodeCursor(page.cursor) : undefined;
    const rows = await this.prisma.session.findMany({
      where: {
        userId: auth.user.id,
        expiresAt: { gt: new Date() },
        ...(cursor && {
          OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
        }),
      },
      select: { id: true, userAgent: true, ipAddress: true, createdAt: true, updatedAt: true, expiresAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: page.limit + 1,
    });
    return toPage(
      rows,
      page.limit,
      (row) => ({ createdAt: row.createdAt, id: row.id }),
      (row) => ({
        id: row.id,
        client: sessionClient(row.userAgent),
        userAgent: row.userAgent,
        ipAddress: row.ipAddress,
        createdAt: row.createdAt.toISOString(),
        lastActiveAt: row.updatedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        current: row.id === auth.session.id,
      }),
    );
  }

  /** Revokes one of the caller's sessions. Another user's session id is indistinguishable from a missing one. */
  async revokeSession(auth: AuthContext, sessionId: string): Promise<void> {
    const { count } = await this.prisma.session.deleteMany({ where: { id: sessionId, userId: auth.user.id } });
    if (count === 0) throw new NotFoundException({ code: "SESSION_NOT_FOUND", message: "Session not found." });
  }
}
