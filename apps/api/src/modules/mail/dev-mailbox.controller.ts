import { Controller, Get, Inject, NotFoundException } from "@nestjs/common";
import { type DevEmail } from "@agentos/contracts";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { Public } from "../auth/auth.decorators";

/**
 * Development only: lists stored emails so password resets can be completed
 * locally. Returns 404 unless the dev
 * transport is active outside production.
 */
@Controller("dev/mailbox")
export class DevMailboxController {
  constructor(
    @Inject(API_CONFIG) private readonly env: ApiEnv,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Get()
  async list(): Promise<{ items: DevEmail[] }> {
    if (this.env.MAIL_TRANSPORT !== "dev" || this.env.NODE_ENV === "production") throw new NotFoundException();
    const rows = await this.prisma.devEmail.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
    return { items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })) };
  }
}
