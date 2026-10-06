import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { PrismaClient, prismaOptions } from "@agentos/db";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(API_CONFIG) config: ApiEnv) {
    // Connection is lazy: the API boots even if the database is down, and
    // the health endpoint reports it instead of the process crash-looping.
    super(prismaOptions(config.DATABASE_URL));
  }

  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
