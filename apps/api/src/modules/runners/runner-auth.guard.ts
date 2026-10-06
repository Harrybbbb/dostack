import { createHash } from "node:crypto";
import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { RUNNER_TOKEN_PREFIX } from "@agentos/contracts";
import { type Request } from "express";
import { PrismaService } from "../../infrastructure/database/prisma.service";

export interface RunnerIdentity {
  id: string;
  workspaceId: string;
  name: string;
}

export type RunnerRequest = Request & { runner?: RunnerIdentity };

export const hashRunnerToken = (token: string) => createHash("sha256").update(token).digest("hex");

function unauthorized(): UnauthorizedException {
  return new UnauthorizedException({
    code: "RUNNER_UNAUTHENTICATED",
    message: "This runner isn't registered or was revoked. Register it again with `dostack runner register`.",
  });
}

/**
 * Authenticates a local runner by its own scoped token (never a user
 * session). Revoked runners are rejected on their next request.
 */
@Injectable()
export class RunnerAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RunnerRequest>();
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token.startsWith(RUNNER_TOKEN_PREFIX)) throw unauthorized();
    const runner = await this.prisma.runner.findUnique({
      where: { tokenHash: hashRunnerToken(token) },
      select: { id: true, workspaceId: true, name: true, revokedAt: true },
    });
    if (!runner || runner.revokedAt) throw unauthorized();
    req.runner = { id: runner.id, workspaceId: runner.workspaceId, name: runner.name };
    return true;
  }
}
