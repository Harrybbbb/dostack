import { type INestApplication } from "@nestjs/common";
import { toNodeHandler } from "better-auth/node";
import { type Express, json, type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter";
import { type ApiEnv } from "./config/env.schema";
import { AUTH } from "./modules/auth/auth.constants";
import { AUTH_BASE_PATH, type Auth } from "./modules/auth/auth.factory";

/**
 * HTTP-level setup shared by `main.ts` and integration tests. The app must be
 * created with `bodyParser: false`: Better Auth reads the raw request body, so
 * its handler is mounted before the JSON parser used by Nest routes.
 */
export function configureApp(app: INestApplication, env: Pick<ApiEnv, "WEB_BASE_URL" | "TRUSTED_PROXIES">): void {
  const express = app.getHttpAdapter().getInstance() as Express;
  // Express resolves the client IP by walking X-Forwarded-For only through
  // trusted proxies; spoofed headers from direct clients are ignored.
  express.set("trust proxy", env.TRUSTED_PROXIES.length ? env.TRUSTED_PROXIES : false);
  app.use(normalizeClientIp);

  app.setGlobalPrefix("v1");
  app.use(helmet());
  app.enableCors({ origin: env.WEB_BASE_URL, credentials: true });

  express.all(`${AUTH_BASE_PATH}/*splat`, toNodeHandler(app.get<Auth>(AUTH)));
  // Resume uploads (ADR 0014) are base64 JSON of up to 5 MB; everything else keeps the small limit.
  app.use("/v1/me/resume", json({ limit: "8mb" }));
  app.use(json({ limit: "1mb" }));

  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
}

/**
 * Replaces X-Forwarded-For with the single client IP Express resolved, so
 * Better Auth (rate limiting, session records) sees one trustworthy value.
 */
export function normalizeClientIp(req: Request, _res: Response, next: NextFunction): void {
  if (req.ip) req.headers["x-forwarded-for"] = req.ip;
  else delete req.headers["x-forwarded-for"];
  next();
}
