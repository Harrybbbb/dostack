import { Global, Module } from "@nestjs/common";
import { ConfigModule, WORKER_CONFIG } from "./config/config.module";
import { type WorkerEnv } from "./config/env.schema";
import { HeartbeatModule } from "./heartbeat/heartbeat.module";
import { InfrastructureModule } from "./infrastructure/infrastructure.module";
import { RunsModule } from "./runs/runs.module";
import { createLogger, LOGGER } from "./telemetry/logger";

@Global()
@Module({
  providers: [{ provide: LOGGER, inject: [WORKER_CONFIG], useFactory: (config: WorkerEnv) => createLogger(config) }],
  exports: [LOGGER],
})
class TelemetryModule {}

@Module({
  imports: [ConfigModule, TelemetryModule, InfrastructureModule, HeartbeatModule, RunsModule],
})
export class WorkerModule {}
