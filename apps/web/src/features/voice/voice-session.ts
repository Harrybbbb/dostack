import { UtteranceAssembler, VOICE_AUDIO, VOICE_PATH, voiceServerMessageSchema } from "@agentos/contracts";
import { SPEECH_GATE, SpeechGate } from "./vad/speech-gate";
import { type SpeechDetector } from "./vad/silero";

export type VoiceSessionState = "connecting" | "listening" | "stopping" | "closed";

export interface VoiceSessionEvents {
  onState(state: VoiceSessionState): void;
  /** Live caption: words heard since the last finished phrase (changes as recognition firms up). */
  onCaption(text: string): void;
  /** A finished phrase: the speaker paused, so it can be acted on now while they keep talking. */
  onPhrase(text: string): void;
  /** Microphone loudness, 0–1, about ten times a second. */
  onLevel(level: number): void;
  /** Plain-language problem; the session has ended. */
  onError(message: string): void;
}

export class VoiceSessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceSessionError";
  }
}

const WORKLET_URL = "/voice/pcm-recorder.js";
/** Audio captured before the socket opens is held (up to ~5 s) rather than lost. */
const MAX_PENDING_CHUNKS = 50;
/** With the voice gate closed nothing is sent; this often, the server hears that the session is still on. */
const KEEPALIVE_MS = 15_000;
/** Each chunk the recorder posts is 100 ms of 16 kHz audio (public/voice/pcm-recorder.js). */
const CHUNK_SECONDS = 0.1;

export interface VoiceSessionOptions {
  /**
   * Scores audio for speech (Silero VAD, the Mac app's notch): only speech, with a little around it, reaches
   * the speech service. If it can't load, everything is sent, as without it.
   */
  detector?: () => Promise<SpeechDetector>;
}

function socketUrl(workspaceId: string | undefined): string {
  const url = new URL(VOICE_PATH, window.location.href);
  // Lets the server tune recognition to this workspace (agent names, names the person mentioned).
  if (workspaceId) url.searchParams.set("workspaceId", workspaceId);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

async function audioContext(): Promise<AudioContext> {
  // At 16 kHz the browser resamples for us; some browsers refuse a custom rate, so fall back.
  try {
    return new AudioContext({ sampleRate: VOICE_AUDIO.sampleRate, latencyHint: "interactive" });
  } catch {
    return new AudioContext({ latencyHint: "interactive" });
  }
}

/**
 * One continuous listening session: microphone → API (WebSocket) → words back. Phrases are emitted as
 * soon as the speaker pauses, so a caller can act on each one while the person is still talking.
 */
export class VoiceSession {
  private socket: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private readonly assembler = new UtteranceAssembler();
  private readonly pending: ArrayBuffer[] = [];
  private state: VoiceSessionState = "connecting";
  private failed = false;
  private gate: { detector: SpeechDetector; gate: SpeechGate; queue: Promise<void> } | null = null;
  private lastSent = 0;
  /** Audio sent so far (seconds), where speech last ended in it, and where the last finished phrase ends. */
  private sentSeconds = 0;
  private speechEnd = 0;
  private finalEnd = 0;
  private keepalive: ReturnType<typeof setInterval> | undefined;

  private constructor(
    private readonly events: VoiceSessionEvents,
    private readonly workspaceId?: string,
    private readonly options: VoiceSessionOptions = {},
  ) {}

  /** Asks for the microphone and connects. Throws `VoiceSessionError` with a message people can act on. */
  static async start(
    events: VoiceSessionEvents,
    workspaceId?: string,
    options: VoiceSessionOptions = {},
  ): Promise<VoiceSession> {
    const session = new VoiceSession(events, workspaceId, options);
    try {
      await session.open();
    } catch (error) {
      session.teardown();
      throw error;
    }
    return session;
  }

  private async open(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") {
      throw new VoiceSessionError("This browser can't use the microphone here.");
    }
    this.events.onState("connecting");
    // The speech detector loads while the microphone opens; failing to load just means no gate.
    const detecting = this.options.detector?.().catch(() => null) ?? Promise.resolve(null);
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      const denied =
        error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      throw new VoiceSessionError(
        denied
          ? "Microphone access is blocked. Allow it for this site in your browser, then try again."
          : "No microphone was found.",
      );
    }

    this.context = await audioContext();
    // Started without a click (the Mac app's shortcut), audio may begin suspended; it never records then.
    if (this.context.state === "suspended") await this.context.resume().catch(() => undefined);
    await this.context.audioWorklet.addModule(WORKLET_URL);
    let source: MediaStreamAudioSourceNode;
    try {
      source = this.context.createMediaStreamSource(this.stream);
    } catch {
      // A browser that can't mix rates: capture at the device rate; the worklet downsamples.
      await this.context.close();
      this.context = new AudioContext({ latencyHint: "interactive" });
      await this.context.audioWorklet.addModule(WORKLET_URL);
      source = this.context.createMediaStreamSource(this.stream);
    }
    this.node = new AudioWorkletNode(this.context, "dostack-pcm-recorder");
    const detector = await detecting;
    if (detector) this.gate = { detector, gate: new SpeechGate(), queue: Promise.resolve() };
    this.node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; level: number }>) => {
      this.events.onLevel(Math.min(1, event.data.level * 4));
      this.capture(event.data.pcm);
    };
    source.connect(this.node);

    const socket = new WebSocket(socketUrl(this.workspaceId));
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onmessage = (event) => this.onMessage(event.data);
    socket.onclose = () => {
      if (this.state === "connecting") return; // the open() promise below reports it
      if (!this.failed && this.state !== "stopping" && this.state !== "closed") {
        this.fail("Voice disconnected. Start it again to keep talking.");
        return;
      }
      this.finish();
    };
    socket.onerror = () => undefined; // onclose follows with the outcome
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener(
        "close",
        () => reject(new VoiceSessionError("Voice isn't available right now. Try again in a moment.")),
        { once: true },
      );
    });
    for (const chunk of this.pending.splice(0)) socket.send(chunk);
    this.lastSent = Date.now();
    // Listening now: the server holds the audio while it connects to the speech service (up to a second or
    // two), then transcribes it, so nothing said in the meantime is lost and nobody waits to start talking.
    this.setState("listening");
    if (this.gate) {
      this.keepalive = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN && Date.now() - this.lastSent > KEEPALIVE_MS) {
          socket.send(JSON.stringify({ type: "keepalive" }));
          this.lastSent = Date.now();
        }
      }, 1_000);
    }
  }

  /** A captured chunk: through the voice gate when there is one (in order), else straight on. */
  private capture(chunk: ArrayBuffer): void {
    const gate = this.gate;
    if (!gate) return this.sendAudio(chunk);
    gate.queue = gate.queue.then(async () => {
      let probability: number;
      try {
        probability = await gate.detector.probability(new Int16Array(chunk));
      } catch {
        probability = 1; // a scoring failure must never drop what the person said
      }
      for (const part of gate.gate.push(chunk, probability)) this.sendAudio(part);
      // Where in the audio sent the person last spoke (this chunk, if it held speech and went out).
      if (probability >= SPEECH_GATE.stay && gate.gate.open) this.speechEnd = this.sentSeconds;
    });
  }

  private sendAudio(chunk: ArrayBuffer): void {
    // While stopping, only chunks captured before the stop are still on their way (the microphone is off).
    if (this.state === "closed") return;
    this.sentSeconds += chunk.byteLength / 2 / VOICE_AUDIO.sampleRate;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(chunk);
      this.lastSent = Date.now();
      return;
    }
    this.pending.push(chunk);
    if (this.pending.length > MAX_PENDING_CHUNKS) this.pending.shift();
  }

  private onMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let raw: unknown;
    try {
      raw = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = voiceServerMessageSchema.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === "ready") return;
    if (message.type === "error") return this.fail(message.message);
    if (message.type === "transcript" && message.speechFinal && message.end !== undefined) {
      this.finalEnd = Math.max(this.finalEnd, message.end);
    }
    const phrase = this.assembler.push(message);
    this.events.onCaption(this.assembler.pending);
    if (phrase) this.events.onPhrase(phrase);
    // Let go already, and those were the last words: finish now rather than wait for the server to close.
    if (this.state === "stopping" && this.settled()) this.finish();
  }

  /**
   * Everything said has come back as final words: the speech service finished a phrase at or after the last
   * audio that held speech (positions in the audio sent, so a lagging service can't fool it), and nothing
   * is half-heard. Only knowable with the voice gate.
   */
  private settled(): boolean {
    return (
      this.gate !== null &&
      this.speechEnd > 0 &&
      !this.assembler.pending &&
      this.finalEnd >= this.speechEnd - CHUNK_SECONDS / 2
    );
  }

  /** Stops the microphone, lets the last words arrive (they're still acted on), then closes. */
  stop(): void {
    if (this.state === "stopping" || this.state === "closed") return;
    this.setState("stopping");
    this.releaseMicrophone();
    // Chunks still being scored hold the last words: send them before asking the server to finish.
    const scored = this.gate?.queue ?? Promise.resolve();
    void scored.then(() => {
      if (this.settled()) return this.finish(); // the last words are already in: no need to wait
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ type: "stop" }));
        // The server closes once the words are flushed; don't wait forever.
        setTimeout(() => this.finish(), 2_500);
      } else {
        this.finish();
      }
    });
  }

  private fail(message: string): void {
    if (this.failed || this.state === "closed") return;
    this.failed = true;
    this.events.onError(message);
    this.finish();
  }

  private finish(): void {
    if (this.state === "closed") return;
    const last = this.assembler.flush();
    if (last && !this.failed) this.events.onPhrase(last);
    this.teardown();
    this.events.onCaption("");
    this.setState("closed");
  }

  private teardown(): void {
    clearInterval(this.keepalive);
    this.gate?.detector.release();
    this.gate = null;
    this.releaseMicrophone();
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) this.socket.close(1000);
    this.socket = null;
  }

  private releaseMicrophone(): void {
    this.node?.port.close();
    this.node?.disconnect();
    this.node = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.events.onLevel(0);
  }

  private setState(state: VoiceSessionState): void {
    if (this.state === state || this.state === "closed") return;
    this.state = state;
    this.events.onState(state);
  }
}
