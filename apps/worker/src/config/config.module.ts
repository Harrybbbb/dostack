import { Global, Module } from "@nestjs/common";
import { parseWorkerEnv, type WorkerEnv } from "./env.schema";

export const WORKER_CONFIG = Symbol("WORKER_CONFIG");

@Global()
@Module({
  providers: [{ provide: WORKER_CONFIG, useFactory: (): WorkerEnv => parseWorkerEnv(process.env) }],
  exports: [WORKER_CONFIG],
})
export class ConfigModule {}
