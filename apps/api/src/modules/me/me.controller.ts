import { Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { type Me, type Page, type PageQuery, pageQuerySchema, type SessionInfo } from "@agentos/contracts";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { type AuthContext, CurrentAuth } from "../auth/auth.decorators";
import { MeService } from "./me.service";

const sessionIdPipe = new ParseUUIDPipe({
  exceptionFactory: () => new NotFoundException({ code: "SESSION_NOT_FOUND", message: "Session not found." }),
});

@Controller("me")
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get()
  get(@CurrentAuth() auth: AuthContext): Me {
    return this.me.me(auth);
  }

  @Get("sessions")
  sessions(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(pageQuerySchema)) page: PageQuery,
  ): Promise<Page<SessionInfo>> {
    return this.me.listSessions(auth, page);
  }

  /** Revokes a session (e.g. a lost laptop's CLI login). Takes effect on the next request. */
  @Delete("sessions/:sessionId")
  @HttpCode(204)
  async revoke(@CurrentAuth() auth: AuthContext, @Param("sessionId", sessionIdPipe) sessionId: string): Promise<void> {
    await this.me.revokeSession(auth, sessionId);
  }
}
