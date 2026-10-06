import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from "@nestjs/common";
import { PrismaClient, prismaOptions } from "@agentos/db";
import { Redis } from "ioredis";
import { WORKER_CONFIG } from "../config/config.module";
import { type WorkerEnv } from "../config/env.schema";

export const REDIS = Symbol("REDIS");

@Injectable()
export class PrismaService extends PrismaClient {
  constructor(@Inject(WORKER_CONFIG) config: WorkerEnv) {
    super(prismaOptions(config.DATABASE_URL));
  }
}

/** Closes shared connections in the final shutdown phase, after modules finish their cleanup. */
@Injectable()
class ConnectionsLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
    await this.prisma.$disconnect();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [WORKER_CONFIG],
      useFactory: (config: WorkerEnv) => {
        const client = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 });
        // ioredis retries connections itself; failures surface where commands are used.
        client.on("error", () => undefined);
        return client;
      },
    },
    PrismaService,
    ConnectionsLifecycle,
  ],
  exports: [REDIS, PrismaService],
})
export class InfrastructureModule {}
