import { Controller, Get, HttpStatus, Res } from "@nestjs/common";
import { type HealthResponse } from "@agentos/contracts";
import { type Response } from "express";
import { Public } from "../auth/auth.decorators";
import { HealthService } from "./health.service";

@Public()
@Controller("health")
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Readiness: 200 for `ok`/`degraded`, 503 when a required dependency is down. */
  @Get()
  async readiness(@Res({ passthrough: true }) res: Response): Promise<HealthResponse> {
    const result = await this.health.check();
    res.status(result.status === "down" ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.OK);
    return result;
  }

  /** Liveness: the process is up and serving HTTP. Does not touch dependencies. */
  @Get("live")
  liveness(): { status: "ok" } {
    return { status: "ok" };
  }
}
