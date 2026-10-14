// Copies ONNX Runtime's WebAssembly into public/voice/vad/, where the voice notch loads it next to the
// Silero VAD model (features/voice/vad). It's ~14 MB, so it comes from node_modules rather than git.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The package exports no package.json; its "./wasm" entry sits in dist/, next to the .wasm files.
const dist = dirname(createRequire(import.meta.url).resolve("onnxruntime-web/wasm"));
const target = join(root, "public/voice/vad");
mkdirSync(target, { recursive: true });
copyFileSync(join(dist, "ort-wasm-simd-threaded.wasm"), join(target, "ort-wasm-simd-threaded.wasm"));
