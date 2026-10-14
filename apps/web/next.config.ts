import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { type NextConfig } from "next";

// In the monorepo, the single .env lives at the repo root. Real env vars win.
const rootEnv = resolve(process.cwd(), "../../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const apiInternalUrl = process.env.API_INTERNAL_URL;
if (!apiInternalUrl || !/^https?:\/\//.test(apiInternalUrl)) {
  throw new Error("API_INTERNAL_URL must be set to the API's http(s) URL (e.g. http://localhost:4000).");
}

const isDev = process.env.NODE_ENV !== "production";

// Voice commands use a same-origin WebSocket (/v1/voice/listen). 'self' covers ws(s) in current
// browsers; the explicit origin keeps older Safari working too.
const webOrigin = new URL(process.env.WEB_BASE_URL ?? "http://localhost:3000");
const socketOrigin = `${webOrigin.protocol === "https:" ? "wss:" : "ws:"}//${webOrigin.host}`;

/**
 * Same-origin by design: the browser only talks to this origin (the API sits
 * behind the /v1 proxy). Inline styles are needed by Emotion (Chakra) and
 * inline scripts by Next.js's bootstrap; development also needs eval for
 * React Refresh.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  // 'wasm-unsafe-eval': WebAssembly only (the voice notch's speech detector, ONNX Runtime), not JS eval.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' ${socketOrigin}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The microphone is only for voice commands, and only on our own pages.
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    optimizePackageImports: ["@chakra-ui/react", "lucide-react"],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  // The browser only ever talks to this origin. /v1/* is proxied to the API,
  // so session cookies are first-party and no CORS is involved.
  async rewrites() {
    return [{ source: "/v1/:path*", destination: `${apiInternalUrl.replace(/\/$/, "")}/v1/:path*` }];
  },
};

export default nextConfig;
