import { defineConfig } from "vitest/config";

// Drives the real app (Electron + the running web app and API). Needs `pnpm dev` and a dev account in .env.
export default defineConfig({
  test: { include: ["test/**/*.e2e.ts"], environment: "node", testTimeout: 180_000, hookTimeout: 120_000 },
});
