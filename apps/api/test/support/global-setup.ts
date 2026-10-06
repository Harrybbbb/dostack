import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { Client } from "pg";
import { loadDotEnv } from "../../src/config/load-env";
import { testDatabaseUrl } from "./test-database";

/** Creates the test database if needed and applies migrations before integration suites run. */
export default async function setup(): Promise<void> {
  if (process.env.AGENTOS_INTEGRATION !== "1") return;
  loadDotEnv();
  const target = new URL(testDatabaseUrl());
  const name = target.pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Refusing to create database with unsafe name "${name}"`);

  const admin = new URL(target);
  admin.pathname = "/postgres";
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (!rowCount) await client.query(`CREATE DATABASE "${name}"`);
  } finally {
    await client.end();
  }

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: resolve(__dirname, "../../../../packages/db"),
    env: { ...process.env, DATABASE_URL: target.toString() },
    stdio: "pipe",
  });
}
