import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client";

export * from "./generated/prisma/client";

/**
 * Prisma 7 talks to PostgreSQL through a driver adapter. Connections are
 * lazy, so a process can start while the database is down and report it.
 */
export function prismaOptions(databaseUrl: string): ConstructorParameters<typeof PrismaClient>[0] {
  return { adapter: new PrismaPg({ connectionString: databaseUrl }) };
}
export * from "./run-events";
export * from "./secrets";
