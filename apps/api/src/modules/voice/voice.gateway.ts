import { type IncomingMessage, type Server } from "node:http";
import { type Duplex } from "node:stream";
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { VOICE_PATH, voiceClientMessageSchema, type VoiceServerMessage } from "@agentos/contracts";
import { fromNodeHeaders } from "better-auth/node";
import WebSocket, { type RawData, WebSocketServer } from "ws";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { RedisRateLimiter } from "../../infrastructure/redis/rate-limiter";
import { RedisService } from "../../infrastructure/redis/redis.service";
import { AUTH } from "../auth/auth.constants";
import { type Auth } from "../auth/auth.factory";
import { deepgramListenUrl, toVoiceMessage } from "./deepgram";
import { buildKeyterms } from "./vocabulary";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Open voice sessions one person may have at once (e.g. two tabs). */
const MAX_SESSIONS_PER_USER = 2;
const CONNECTS_PER_MINUTE = 20;
/** Audio frames are ~100 ms of 16 kHz PCM (3.2 KB); anything far larger is not ours. */
const MAX_FRAME_BYTES = 64 * 1024;
/** Audio held while transcription connects (~10 s); beyond that the oldest is dropped. */
const MAX_BUFFERED_BYTES = 320 * 1024;
const KEEPALIVE_MS = 5_000;
/** No audio for this long means the tab went away without closing; end the session. */
const IDLE_MS = 60_000;

const UNAVAILABLE = "Voice isn't available right now. Try again in a moment.";

/**
 * Voice commands over a WebSocket at `/v1/voice/listen` (ADR 0010). The browser streams microphone audio;
 * the API forwards it to Deepgram with the server's key and sends back only words. Same session rules as
 * every other route (cookie from the web app or CLI bearer), plus an Origin check: browsers don't apply
 * CORS to WebSockets, so a cookie-authenticated upgrade must come from the web app itself.
 */
@Injectable()
export class VoiceGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(VoiceGateway.name);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  private readonly sessions = new Map<string, Set<WebSocket>>();
  private readonly limiter: RedisRateLimiter;
  private server: Server | undefined;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(API_CONFIG) private readonly env: ApiEnv,
    private readonly prisma: PrismaService,
    redis: RedisService,
  ) {
    this.limiter = new RedisRateLimiter(
      redis.client,
      env.NODE_ENV === "test" ? `agentos:rate:test-${process.pid}-${Date.now()}:` : "agentos:rate:",
    );
  }

  get available(): boolean {
    return Boolean(this.env.DEEPGRAM_API_KEY);
  }

  onApplicationBootstrap(): void {
    this.server = this.adapterHost.httpAdapter?.getHttpServer() as Server | undefined;
    this.server?.on("upgrade", this.onUpgrade);
  }

  onApplicationShutdown(): void {
    this.server?.off("upgrade", this.onUpgrade);
    for (const client of this.wss.clients) client.close(1001, "Server shutting down");
    this.wss.close();
  }

  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== VOICE_PATH) return; // not ours: leave other upgrade handlers alone
    void this.accept(req, socket, head).catch((error: unknown) => {
      this.logger.warn({ err: error }, "Voice upgrade failed");
      reject(socket, 500, "Internal Server Error");
    });
  };

  private async accept(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const { cookie, authorization, origin } = req.headers;
    if (cookie && !authorization && origin !== new URL(this.env.WEB_BASE_URL).origin) {
      return reject(socket, 403, "Forbidden");
    }
    const session = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) return reject(socket, 401, "Unauthorized");
    if (!this.env.DEEPGRAM_API_KEY) return reject(socket, 503, "Service Unavailable");
    const userId = session.user.id;
    const limit = await this.limiter.consume(`voice:${userId}`, { window: 60, max: CONNECTS_PER_MINUTE });
    if (!limit.allowed || (this.sessions.get(userId)?.size ?? 0) >= MAX_SESSIONS_PER_USER) {
      return reject(socket, 429, "Too Many Requests");
    }
    const workspaceId = new URL(req.url ?? "", "http://x").searchParams.get("workspaceId");
    const keyterms = await this.vocabulary(userId, workspaceId);
    this.wss.handleUpgrade(req, socket, head, (client) =>
      this.relay(client, userId, this.env.DEEPGRAM_API_KEY!, keyterms),
    );
  }

  /**
   * Words to expect for this person: common apps plus, for a workspace they belong to, their agents' names
   * and names they've mentioned to agents. A workspace they don't belong to just gets the common list.
   */
  private async vocabulary(userId: string, workspaceId: string | null): Promise<string[]> {
    if (!workspaceId || !UUID.test(workspaceId)) return buildKeyterms();
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true },
    });
    if (!member) return buildKeyterms();
    const [agents, memories] = await Promise.all([
      this.prisma.agent.findMany({
        where: { workspaceId, status: "ACTIVE" },
        select: { name: true },
        orderBy: { updatedAt: "desc" },
        take: 30,
      }),
      this.prisma.agentMemory.findMany({
        where: { workspaceId, userId },
        select: { content: true },
        orderBy: { updatedAt: "desc" },
        take: 100,
      }),
    ]);
    return buildKeyterms({ agentNames: agents.map((a) => a.name), memories: memories.map((m) => m.content) });
  }

  /** Pipes one person's microphone to Deepgram and the words back, until either side ends. */
  private relay(client: WebSocket, userId: string, apiKey: string, keyterms: string[]): void {
    const own = this.sessions.get(userId) ?? new Set<WebSocket>();
    own.add(client);
    this.sessions.set(userId, own);

    const send = (message: VoiceServerMessage) => {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message));
    };
    const upstream = new WebSocket(
      deepgramListenUrl({
        url: this.env.DEEPGRAM_URL,
        model: this.env.DEEPGRAM_MODEL,
        language: this.env.DEEPGRAM_LANGUAGE,
        keyterms,
      }),
      { headers: { Authorization: `Token ${apiKey}` }, handshakeTimeout: 10_000 },
    );
    const buffered: Buffer[] = [];
    let bufferedBytes = 0;
    let lastAudio = Date.now();
    let lastUpstreamSend = Date.now();
    let ended = false;

    const end = (code: number, reason: string, message?: string) => {
      if (ended) return;
      ended = true;
      clearInterval(timer);
      clearTimeout(deadline);
      if (message) send({ type: "error", message });
      own.delete(client);
      if (own.size === 0) this.sessions.delete(userId);
      if (client.readyState === WebSocket.OPEN) client.close(code, reason);
      if (upstream.readyState === WebSocket.OPEN) {
        // Let Deepgram flush the last words, then close.
        upstream.send(JSON.stringify({ type: "CloseStream" }));
        setTimeout(() => upstream.terminate(), 1_500).unref();
      } else {
        upstream.terminate();
      }
    };
    const toUpstream = (data: Buffer | string) => {
      upstream.send(data);
      lastUpstreamSend = Date.now();
    };

    const timer = setInterval(() => {
      if (Date.now() - lastAudio > IDLE_MS) return end(1000, "Idle");
      // Deepgram ends a stream after ~10 s without data; keep it open through pauses.
      if (upstream.readyState === WebSocket.OPEN && Date.now() - lastUpstreamSend > KEEPALIVE_MS) {
        toUpstream(JSON.stringify({ type: "KeepAlive" }));
      }
    }, 1_000);
    const deadline = setTimeout(
      () =>
        end(
          1000,
          "Session limit",
          `Voice sessions last up to ${Math.round(this.env.VOICE_MAX_SESSION_SECONDS / 60)} minutes. Start again to keep talking.`,
        ),
      this.env.VOICE_MAX_SESSION_SECONDS * 1000,
    );

    upstream.on("open", () => {
      for (const chunk of buffered.splice(0)) toUpstream(chunk);
      bufferedBytes = 0;
      send({ type: "ready" });
    });
    upstream.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) return;
      const message = toVoiceMessage(data.toString());
      if (message) send(message);
    });
    upstream.on("unexpected-response", (_req, res) => {
      // Status only: provider error bodies never reach logs or people.
      this.logger.warn({ status: res.statusCode }, "Speech recognition refused the connection");
      end(1011, "Unavailable", UNAVAILABLE);
    });
    upstream.on("error", () => end(1011, "Unavailable", UNAVAILABLE));
    upstream.on("close", () => end(1000, "Done"));

    client.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]);
        lastAudio = Date.now();
        if (upstream.readyState === WebSocket.OPEN) return toUpstream(chunk);
        buffered.push(chunk);
        bufferedBytes += chunk.length;
        while (bufferedBytes > MAX_BUFFERED_BYTES && buffered.length) bufferedBytes -= buffered.shift()!.length;
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        return;
      }
      const message = voiceClientMessageSchema.safeParse(parsed);
      if (!message.success) return;
      // Quiet but present (the voice gate holds back silence): not idle. Deepgram gets its own KeepAlive above.
      if (message.data.type === "keepalive") {
        lastAudio = Date.now();
        return;
      }
      if (upstream.readyState === WebSocket.OPEN) {
        toUpstream(JSON.stringify({ type: "CloseStream" })); // flushes the last words; Deepgram then closes
      }
    });
    client.on("close", () => end(1000, "Client closed"));
    client.on("error", () => end(1011, "Client error"));
  }
}

function reject(socket: Duplex, status: number, text: string): void {
  if (socket.writable) socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}
