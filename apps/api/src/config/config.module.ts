import { Global, Module } from "@nestjs/common";
import { type ApiEnv, parseApiEnv } from "./env.schema";

export const API_CONFIG = Symbol("API_CONFIG");

@Global()
@Module({
  providers: [{ provide: API_CONFIG, useFactory: (): ApiEnv => parseApiEnv(process.env) }],
  exports: [API_CONFIG],
})
export class ConfigModule {}
