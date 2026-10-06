import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { AppModule } from "./app.module";
import { configureApp } from "./bootstrap";
import { InvalidConfigError, parseApiEnv } from "./config/env.schema";
import { loadDotEnv } from "./config/load-env";

async function bootstrap(): Promise<void> {
  loadDotEnv();
  let env;
  try {
    env = parseApiEnv(process.env);
  } catch (error) {
    if (error instanceof InvalidConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }

  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  app.useLogger(app.get(Logger));
  configureApp(app, env);
  await app.listen(env.API_PORT);
  app.get(Logger).log(`API listening on http://localhost:${env.API_PORT}/v1`, "Bootstrap");
}

void bootstrap();
