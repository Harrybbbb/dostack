import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { fromNodeHeaders } from "better-auth/node";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { type Auth } from "./auth.factory";
import { AUTH, IS_PUBLIC } from "./auth.constants";
import { type AuthenticatedRequest } from "./auth.decorators";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie sessions: a state-changing request that carries
 * cookies must come from the web app's origin. Bearer-token clients (the CLI)
 * send no cookies and are unaffected. Complements SameSite=Lax cookies, which
 * do not cover same-site, cross-origin requests.
 */
export function isTrustedOrigin(
  headers: { origin?: string; cookie?: string; authorization?: string },
  method: string,
  webOrigin: string,
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true;
  if (!headers.cookie || headers.authorization) return true;
  return headers.origin === new URL(webOrigin).origin;
}

/**
 * Global guard: every route requires a valid session (cookie from the web app
 * or `Authorization: Bearer` from the CLI) unless marked @Public().
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(API_CONFIG) private readonly config: ApiEnv,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!isTrustedOrigin(req.headers, req.method, this.config.WEB_BASE_URL)) {
      throw new ForbiddenException({ code: "INVALID_ORIGIN", message: "Request origin is not allowed." });
    }
    const result = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!result) {
      throw new UnauthorizedException({ code: "UNAUTHENTICATED", message: "Sign in to continue." });
    }
    req.auth = {
      user: {
        id: result.user.id,
        email: result.user.email,
        name: result.user.name,
        createdAt: result.user.createdAt,
      },
      session: { id: result.session.id, userId: result.session.userId, expiresAt: result.session.expiresAt },
    };
    return true;
  }
}
