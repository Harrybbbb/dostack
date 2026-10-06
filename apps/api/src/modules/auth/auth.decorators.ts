import { createParamDecorator, type ExecutionContext, SetMetadata } from "@nestjs/common";
import { type Request } from "express";
import { IS_PUBLIC } from "./auth.constants";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  createdAt: Date;
}

export interface AuthSession {
  id: string;
  userId: string;
  expiresAt: Date;
}

export interface AuthContext {
  user: AuthUser;
  session: AuthSession;
}

export type AuthenticatedRequest = Request & { auth?: AuthContext };

/** Opts a route out of the global session guard. Use sparingly. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** The authenticated caller. Only valid on routes behind the session guard. */
export const CurrentAuth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const auth = ctx.switchToHttp().getRequest<AuthenticatedRequest>().auth;
  if (!auth) throw new Error("CurrentAuth used on a route without an authenticated session");
  return auth;
});
