import { type FactoryProvider, Module } from "@nestjs/common";
import { WORKER_CONFIG } from "../config/config.module";
import { type WorkerEnv } from "../config/env.schema";
import {
  checkOpenAiKey,
  FallbackChatModel,
  OpenAiChatModel,
  OpenAiEmbeddingModel,
  OpenAiWebSearch,
} from "./openai-model";
import { ProviderHealth } from "./provider-health";
import { SystemOneDecisionModel } from "./system-one";
import { type ChatModel, type DecisionModel, type EmbeddingModel, type WebSearch } from "./types";

export const CHAT_MODEL = Symbol("CHAT_MODEL");
/** The fast model for routine action steps (desktop), falling back to CHAT_MODEL (ADR 0011). */
export const ACTION_CHAT_MODEL = Symbol("ACTION_CHAT_MODEL");
export const PROVIDER_HEALTH = Symbol("PROVIDER_HEALTH");
export const DECISION_MODEL = Symbol("DECISION_MODEL");
export const EMBEDDING_MODEL = Symbol("EMBEDDING_MODEL");
export const WEB_SEARCH = Symbol("WEB_SEARCH");

const healthProvider: FactoryProvider<ProviderHealth> = {
  provide: PROVIDER_HEALTH,
  inject: [WORKER_CONFIG],
  useFactory: (config: WorkerEnv) => {
    const health = new ProviderHealth({
      openai: Boolean(config.OPENAI_API_KEY),
      typesafe: Boolean(config.TYPESAFE_API_KEY),
    });
    // A free call at startup, so a wrong key shows up before anyone starts a run.
    if (config.OPENAI_API_KEY && config.NODE_ENV !== "test") {
      void checkOpenAiKey(config.OPENAI_API_KEY, config.OPENAI_BASE_URL, health);
    }
    return health;
  },
};

/** Null when the key isn't configured; the engine reports that on the run. */
const chatModelProvider: FactoryProvider<ChatModel | null> = {
  provide: CHAT_MODEL,
  inject: [WORKER_CONFIG, PROVIDER_HEALTH],
  useFactory: (config: WorkerEnv, health: ProviderHealth) =>
    config.OPENAI_API_KEY
      ? new OpenAiChatModel(
          config.OPENAI_API_KEY,
          config.OPENAI_MODEL,
          config.OPENAI_BASE_URL,
          health,
          config.OPENAI_REASONING_EFFORT,
        )
      : null,
};

/** The model name for action steps: see OPENAI_ACTION_MODEL. */
export function actionModelName(
  config: Pick<WorkerEnv, "OPENAI_ACTION_MODEL" | "OPENAI_MODEL" | "OPENAI_BASE_URL">,
): string {
  return config.OPENAI_ACTION_MODEL ?? (config.OPENAI_BASE_URL ? config.OPENAI_MODEL : "gpt-4.1");
}

const actionChatModelProvider: FactoryProvider<ChatModel | null> = {
  provide: ACTION_CHAT_MODEL,
  inject: [WORKER_CONFIG, PROVIDER_HEALTH, CHAT_MODEL],
  useFactory: (config: WorkerEnv, health: ProviderHealth, chat: ChatModel | null) => {
    const name = actionModelName(config);
    if (!config.OPENAI_API_KEY || !chat || name === config.OPENAI_MODEL) return chat;
    // A reasoning model chosen here still only thinks minimally: these steps are routine.
    const fast = new OpenAiChatModel(config.OPENAI_API_KEY, name, config.OPENAI_BASE_URL, health, "minimal");
    return new FallbackChatModel(fast, chat);
  },
};

const decisionModelProvider: FactoryProvider<DecisionModel | null> = {
  provide: DECISION_MODEL,
  inject: [WORKER_CONFIG, PROVIDER_HEALTH],
  useFactory: (config: WorkerEnv, health: ProviderHealth) =>
    config.TYPESAFE_API_KEY
      ? new SystemOneDecisionModel(
          config.TYPESAFE_API_KEY,
          config.TYPESAFE_MODEL,
          config.TYPESAFE_BASE_URL,
          fetch,
          health,
        )
      : null,
};

/** Null without an OpenAI key or with MEMORY_EMBEDDING_MODEL=none: memories are then ranked by matching words. */
const embeddingModelProvider: FactoryProvider<EmbeddingModel | null> = {
  provide: EMBEDDING_MODEL,
  inject: [WORKER_CONFIG],
  useFactory: (config: WorkerEnv) =>
    config.OPENAI_API_KEY && config.MEMORY_EMBEDDING_MODEL !== "none"
      ? new OpenAiEmbeddingModel(config.OPENAI_API_KEY, config.MEMORY_EMBEDDING_MODEL, config.OPENAI_BASE_URL)
      : null,
};

/** OpenAI's hosted web search; null without a key or on another OpenAI-compatible provider (no such tool). */
const webSearchProvider: FactoryProvider<WebSearch | null> = {
  provide: WEB_SEARCH,
  inject: [WORKER_CONFIG],
  useFactory: (config: WorkerEnv) =>
    // The fast model: searching takes seconds with it, and much longer with a reasoning model for no better links.
    config.OPENAI_API_KEY && !config.OPENAI_BASE_URL
      ? new OpenAiWebSearch(config.OPENAI_API_KEY, actionModelName(config))
      : null,
};

@Module({
  providers: [
    webSearchProvider,
    healthProvider,
    chatModelProvider,
    actionChatModelProvider,
    decisionModelProvider,
    embeddingModelProvider,
  ],
  exports: [CHAT_MODEL, ACTION_CHAT_MODEL, DECISION_MODEL, EMBEDDING_MODEL, PROVIDER_HEALTH, WEB_SEARCH],
})
export class ModelsModule {}
