/**
 * Silero VAD v5 (MIT) in the page, through ONNX Runtime Web's WebAssembly backend. Scores 16 kHz mono audio
 * in 512-sample frames (32 ms), each with the last 64 samples of the one before, as silero-vad's own
 * `OnnxWrapper` does. Loaded only when the voice notch listens; the model and runtime are static files in
 * public/voice/vad (NOTICE.txt there names their licenses).
 */
const FRAME = 512;
const CONTEXT = 64;
const ASSETS = "/voice/vad";

/** Speech probability for a chunk of 16 kHz PCM: the highest of the frames it completed. */
export interface SpeechDetector {
  probability(chunk: Int16Array): Promise<number>;
  release(): void;
}

async function createSession() {
  const ort = await import("onnxruntime-web/wasm");
  ort.env.wasm.wasmPaths = { wasm: `${ASSETS}/ort-wasm-simd-threaded.wasm` };
  // One thread: no SharedArrayBuffer (and its cross-origin isolation headers) needed; a frame takes ~1 ms.
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(`${ASSETS}/silero_vad_v5.onnx`, {
    executionProviders: ["wasm"],
  });
  return { ort, session };
}

/** The model loads once per page; each listening session gets its own state (it remembers recent audio). */
let loaded: ReturnType<typeof createSession> | null = null;

export async function loadSilero(): Promise<SpeechDetector> {
  loaded ??= createSession().catch((error: unknown) => {
    loaded = null; // try again next time
    throw error;
  });
  const { ort, session } = await loaded;
  const sampleRate = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);
  let state = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  let context = new Float32Array(CONTEXT);
  let pending = new Float32Array(0);
  let last = 0;

  return {
    async probability(chunk) {
      const samples = new Float32Array(pending.length + chunk.length);
      samples.set(pending);
      for (let i = 0; i < chunk.length; i++) samples[pending.length + i] = chunk[i]! / 0x8000;
      let best: number | null = null;
      let offset = 0;
      for (; offset + FRAME <= samples.length; offset += FRAME) {
        const frame = samples.subarray(offset, offset + FRAME);
        const input = new Float32Array(CONTEXT + FRAME);
        input.set(context);
        input.set(frame, CONTEXT);
        context = frame.slice(-CONTEXT);
        const out = await session.run({
          input: new ort.Tensor("float32", input, [1, input.length]),
          state,
          sr: sampleRate,
        });
        state = out.stateN as typeof state;
        const value = Number((out.output!.data as Float32Array)[0]);
        best = best === null ? value : Math.max(best, value);
      }
      pending = samples.slice(offset);
      if (best !== null) last = best;
      return last;
    },
    release() {
      // The model stays loaded for the next session; only this session's state is dropped.
      state = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
    },
  };
}
