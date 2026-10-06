import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// SWC is required so Nest's decorator metadata is emitted during tests.
export default defineConfig(({ mode }: { mode: string }) => {
  // `vitest --mode integration` (pnpm test:integration) turns on the suites that need Postgres and Redis. Set
  // here rather than as `AGENTOS_INTEGRATION=1 vitest`, which Windows shells can't run.
  if (mode === "integration") process.env.AGENTOS_INTEGRATION = "1";
  const integration = process.env.AGENTOS_INTEGRATION === "1";
  return {
    test: {
      include: ["src/**/*.spec.ts", "test/**/*.spec.ts"],
      environment: "node",
      // Integration suites share one real database and truncate it between tests.
      fileParallelism: !integration,
      globalSetup: ["./test/support/global-setup.ts"],
    },
    plugins: [swc.vite({ module: { type: "es6" } })],
  };
});
