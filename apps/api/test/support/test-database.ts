/**
 * Integration tests run against `<dev database>_test` (or TEST_DATABASE_URL),
 * never the development database: they truncate every table.
 */
export function testDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TEST_DATABASE_URL) return env.TEST_DATABASE_URL;
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL (or TEST_DATABASE_URL) is required for integration tests");
  const url = new URL(env.DATABASE_URL);
  const name = url.pathname.replace(/^\//, "") || "agentos";
  url.pathname = `/${name.endsWith("_test") ? name : `${name}_test`}`;
  return url.toString();
}
