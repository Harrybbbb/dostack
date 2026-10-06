import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "prisma/config";

const rootEnv = resolve(__dirname, "../../.env");
if (!process.env.DATABASE_URL && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: {
    // `prisma generate` needs no database, so a missing DATABASE_URL must not
    // break it. Commands that do connect (migrate) fail loudly on this host.
    url: process.env.DATABASE_URL ?? "postgresql://unset@database-url-not-set.invalid/unset",
  },
});
