import { Global, Logger, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { RedisRateLimiter } from "../../infrastructure/redis/rate-limiter";
import { RedisService } from "../../infrastructure/redis/redis.service";
import { MailService } from "../mail/mail.service";
import { MeController } from "../me/me.controller";
import { MeService } from "../me/me.service";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { AUTH } from "./auth.constants";
import { createAuth } from "./auth.factory";
import { SessionGuard } from "./session.guard";

@Global()
@Module({
  imports: [WorkspacesModule],
  controllers: [MeController],
  providers: [
    MeService,
    {
      provide: AUTH,
      inject: [PrismaService, API_CONFIG, WorkspacesService, MailService, RedisService],
      useFactory: (
        prisma: PrismaService,
        env: ApiEnv,
        workspaces: WorkspacesService,
        mail: MailService,
        redis: RedisService,
      ) => {
        const logger = new Logger("Auth");
        return createAuth({
          prisma,
          env,
          sendEmail: (email) => mail.send(email),
          // Tests get a fresh namespace per process so counters never leak between runs.
          rateLimitStorage: new RedisRateLimiter(
            redis.client,
            env.NODE_ENV === "test" ? `agentos:rate:test-${process.pid}-${Date.now()}:` : "agentos:rate:",
          ),
          onUserCreated: async (user) => {
            try {
              await workspaces.createPersonal(user);
            } catch (error) {
              // Sign-up still succeeds; the web app offers to create a workspace.
              logger.error({ err: error, userId: user.id }, "Failed to create personal workspace");
            }
          },
        });
      },
    },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
  exports: [AUTH],
})
export class AuthModule {}
