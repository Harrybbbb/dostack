// Bundles the main process and the preload into dist/ (Electron is the only thing left external), so the
// packaged app has no node_modules at all. `--production` minifies and needs DOSTACK_APP_URL or defaults it.
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const production = process.argv.includes("--production");
const defaultServer = process.env.DOSTACK_APP_URL || "http://localhost:3000";

rmSync(join(root, "dist"), { recursive: true, force: true });

const shared = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  sourcemap: production ? false : "linked",
  minify: production,
  legalComments: "none",
  logLevel: "warning",
  define: { __DOSTACK_DEFAULT_SERVER__: JSON.stringify(defaultServer) },
  // The contracts' ESM source rather than their CommonJS build, so unused schemas (and zod, in the
  // preload) are left out.
  alias: { "@agentos/contracts": join(root, "../../packages/contracts/src/index.ts") },
};

await Promise.all([
  build({ ...shared, entryPoints: [join(root, "src/main/index.ts")], outfile: join(root, "dist/main.js") }),
  // Sandboxed preloads may only require("electron"): everything else must be bundled in.
  build({
    ...shared,
    platform: "browser",
    target: "chrome140",
    entryPoints: [join(root, "src/preload/index.ts")],
    outfile: join(root, "dist/preload.js"),
  }),
]);
await import("./build-native.mjs");
console.log(`Built dist/ (${production ? "production" : "development"}, opens ${defaultServer}).`);
