import { randomUUID } from "node:crypto";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { Module, RequestMethod } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { ConfigModule } from "./config/config.module";
import { parseApiEnv } from "./config/env.schema";
import { DatabaseModule } from "./infrastructure/database/database.module";
import { RedisModule } from "./infrastructure/redis/redis.module";
import { AgentsModule } from "./modules/agents/agents.module";
import { AuditModule } from "./modules/audit/audit.module";
import { IntegrationsModule } from "./modules/integrations/integrations.module";
import { MailModule } from "./modules/mail/mail.module";
import { PlatformModule } from "./modules/platform/platform.module";
import { AuthModule } from "./modules/auth/auth.module";
import { HealthModule } from "./modules/health/health.module";
import { ResumeModule } from "./modules/resume/resume.module";
import { RunnersModule } from "./modules/runners/runners.module";
import { RunsModule } from "./modules/runs/runs.module";
import { VoiceModule } from "./modules/voice/voice.module";
import { WorkspacesModule } from "./modules/workspaces/workspaces.module";

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** Honours a well-formed inbound `x-request-id`, otherwise generates one. */
export function requestId(req: IncomingMessage, res: ServerResponse): string {
  const inbound = req.headers["x-request-id"];
  const id = typeof inbound === "string" && REQUEST_ID_PATTERN.test(inbound) ? inbound : randomUUID();
  res.setHeader("x-request-id", id);
  return id;
}

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      useFactory: () => {
        const env = parseApiEnv(process.env);
        return {
          // Explicit Express 5 wildcard syntax (the library default triggers a legacy-route warning).
          forRoutes: [{ path: "{*path}", method: RequestMethod.ALL }],
          pinoHttp: {
            level: env.LOG_LEVEL,
            genReqId: requestId,
            redact: {
              paths: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
              censor: "[REDACTED]",
            },
            autoLogging: { ignore: (req) => req.url?.startsWith("/v1/health") ?? false },
            transport:
              env.NODE_ENV === "development" ? { target: "pino-pretty", options: { singleLine: true } } : undefined,
          },
        };
      },
    }),
    DatabaseModule,
    RedisModule,
    AuditModule,
    MailModule,
    HealthModule,
    AuthModule,
    WorkspacesModule,
    AgentsModule,
    RunsModule,
    IntegrationsModule,
    PlatformModule,
    RunnersModule,
    ResumeModule,
    VoiceModule,
  ],
})
export class AppModule {}
