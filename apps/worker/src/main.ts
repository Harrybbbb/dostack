import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { InvalidConfigError, parseWorkerEnv } from "./config/env.schema";
import { loadDotEnv } from "./config/load-env";
import { WorkerModule } from "./worker.module";

async function bootstrap(): Promise<void> {
  loadDotEnv();
  try {
    parseWorkerEnv(process.env);
  } catch (error) {
    if (error instanceof InvalidConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }

  // A standalone application context: no HTTP server in the worker.
  const app = await NestFactory.createApplicationContext(WorkerModule, { logger: ["error", "warn"] });
  app.enableShutdownHooks(["SIGINT", "SIGTERM"]);
}

void bootstrap();
