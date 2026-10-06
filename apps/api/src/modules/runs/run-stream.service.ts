import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { runControlChannel, type RunControlSignal, runEventsChannel } from "@agentos/contracts";
import { Redis } from "ioredis";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";

type Listener = (message: string) => void;

/**
 * One Redis subscriber connection per API process, fanned out in memory to
 * SSE clients. Redis pub/sub only wakes clients up; the database stays the
 * source of truth (clients replay by sequence), so a missed message is harmless.
 */
@Injectable()
export class RunStreamService implements OnModuleDestroy {
  private readonly subscriber: Redis;
  private readonly publisher: Redis;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(@Inject(API_CONFIG) config: ApiEnv) {
    this.subscriber = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: null });
    this.publisher = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    for (const client of [this.subscriber, this.publisher]) client.on("error", () => undefined);
    this.subscriber.on("message", (channel: string, message: string) => {
      for (const listener of this.listeners.get(channel) ?? []) listener(message);
    });
  }

  async subscribe(runId: string, listener: Listener): Promise<() => Promise<void>> {
    const channel = runEventsChannel(runId);
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      await this.subscriber.subscribe(channel).catch(() => undefined);
    }
    set.add(listener);
    return async () => {
      set.delete(listener);
      if (set.size === 0) {
        this.listeners.delete(channel);
        await this.subscriber.unsubscribe(channel).catch(() => undefined);
      }
    };
  }

  /** Best effort: subscribers also poll the database, so a failed publish only delays delivery. */
  async notify(runId: string, sequence: number): Promise<void> {
    await this.publisher.publish(runEventsChannel(runId), String(sequence)).catch(() => undefined);
  }

  /** Tells the worker executing a run to react now (an interrupt or a cancel). Best effort: it also polls. */
  async control(runId: string, signal: RunControlSignal): Promise<void> {
    await this.publisher.publish(runControlChannel(runId), signal).catch(() => undefined);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(
      [this.subscriber, this.publisher].map((client) => client.quit().catch(() => client.disconnect())),
    );
  }
}
