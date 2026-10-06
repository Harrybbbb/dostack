import OpenAI from "openai";
import { type ProviderHealth } from "./provider-health";
import {
  type AssistantMessage,
  type ChatInput,
  type ChatMessage,
  type ChatModel,
  type EmbeddingModel,
  ModelError,
  providerError,
  type TokenUsage,
  type ToolCall,
  type WebSearch,
  type WebSearchResult,
} from "./types";

type SdkMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

function toSdk(message: ChatMessage): SdkMessage {
  switch (message.role) {
    case "system":
    case "user":
      return { role: message.role, content: message.content };
    case "tool":
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
    case "assistant":
      return {
        role: "assistant",
        content: message.content,
        ...(message.toolCalls?.length && {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function" as const,
            function: { name: call.name, arguments: call.arguments },
          })),
        }),
      };
  }
}

/** Checks the key without spending tokens (lists models). */
export async function checkOpenAiKey(
  apiKey: string,
  baseURL: string | undefined,
  health: ProviderHealth,
): Promise<void> {
  try {
    await new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: 10_000 }).models.list();
    health.record("openai", "ok");
  } catch (error) {
    if (error instanceof OpenAI.APIError && error.status) health.record("openai", error.status);
  }
}

export type ReasoningEffort = "default" | "none" | "minimal" | "low" | "medium" | "high";

/** Only OpenAI reasoning models accept `reasoning_effort`; others (and most local servers) reject it. */
export function reasoningEffortFor(model: string, effort: ReasoningEffort): Exclude<ReasoningEffort, "default"> | null {
  if (effort === "default") return null;
  return /^(gpt-5|o\d)/i.test(model) ? effort : null;
}

/** OpenAI Chat Completions with function tools. */
export class OpenAiChatModel implements ChatModel {
  private readonly client: OpenAI;
  private readonly effort: Exclude<ReasoningEffort, "default"> | null;

  constructor(
    apiKey: string,
    private readonly model: string,
    baseURL?: string,
    private readonly health?: ProviderHealth,
    effort: ReasoningEffort = "low",
  ) {
    this.client = new OpenAI({ apiKey, baseURL, maxRetries: 2, timeout: 120_000 });
    this.effort = reasoningEffortFor(model, effort);
  }

  async complete(input: ChatInput): Promise<{ message: AssistantMessage; usage: TokenUsage }> {
    const body = {
      model: this.model,
      messages: input.messages.map(toSdk),
      ...(() => {
        const effort = input.effort ? reasoningEffortFor(this.model, input.effort) : this.effort;
        return effort ? { reasoning_effort: effort } : {};
      })(),
      ...(input.tools?.length && {
        tools: input.tools.map((tool) => ({
          type: "function" as const,
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        })),
      }),
    };
    try {
      if (input.onToolCall) {
        // Streamed so each tool call can start as soon as its arguments are complete.
        const reply = new StreamedReply(input.onToolCall);
        const stream = await this.client.chat.completions.create(
          { ...body, stream: true, stream_options: { include_usage: true } },
          { signal: input.signal },
        );
        for await (const chunk of stream) reply.push(chunk);
        this.health?.record("openai", "ok");
        return reply.finish();
      }
      const response = await this.client.chat.completions.create(body, { signal: input.signal });
      this.health?.record("openai", "ok");
      const choice = response.choices[0]?.message;
      if (!choice) throw providerError("OpenAI", 502);
      const toolCalls = (choice.tool_calls ?? [])
        .filter((call) => call.type === "function")
        .map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments }));
      return {
        message: { role: "assistant", content: choice.content ?? null, ...(toolCalls.length && { toolCalls }) },
        usage: { input: response.usage?.prompt_tokens ?? 0, output: response.usage?.completion_tokens ?? 0 },
      };
    } catch (error) {
      if (error instanceof ModelError) throw error;
      const status = error instanceof OpenAI.APIError ? error.status : undefined;
      if (status) this.health?.record("openai", status);
      throw providerError("OpenAI", status);
    }
  }
}

/**
 * Tries a fast model first and the main one if it fails, e.g. when the key can't use the fast model. Only
 * while nothing has started: once the fast model announced a tool call (which may already be running),
 * asking again could repeat that action, so the error is passed on instead. Interrupts are never retried.
 */
export class FallbackChatModel implements ChatModel {
  constructor(
    private readonly primary: ChatModel,
    private readonly fallback: ChatModel,
  ) {}

  async complete(input: ChatInput): Promise<{ message: AssistantMessage; usage: TokenUsage }> {
    let announced = false;
    try {
      return await this.primary.complete({
        ...input,
        ...(input.onToolCall && {
          onToolCall: (call: ToolCall) => {
            announced = true;
            input.onToolCall!(call);
          },
        }),
      });
    } catch (error) {
      if (announced || input.signal?.aborted || !(error instanceof ModelError)) throw error;
      return this.fallback.complete(input);
    }
  }
}

/**
 * Rebuilds a streamed reply. Tool calls stream one after another by index, so a call's arguments are
 * complete once the next call starts (or the stream ends): that is when it is announced. A stream that
 * breaks off never reaches `finish`, so a half-written last call is never announced.
 */
export class StreamedReply {
  private content = "";
  private readonly calls: ToolCall[] = [];
  private announced = 0;
  private usage: TokenUsage = { input: 0, output: 0 };

  constructor(private readonly onToolCall?: (call: ToolCall) => void) {}

  push(chunk: OpenAI.Chat.Completions.ChatCompletionChunk): void {
    if (chunk.usage) {
      this.usage = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
    }
    const delta = chunk.choices[0]?.delta;
    if (!delta) return;
    if (delta.content) this.content += delta.content;
    for (const part of delta.tool_calls ?? []) {
      const call = (this.calls[part.index] ??= { id: "", name: "", arguments: "" });
      if (part.id) call.id ||= part.id;
      if (part.function?.name) call.name ||= part.function.name;
      if (part.function?.arguments) call.arguments += part.function.arguments;
      this.announce(part.index);
    }
  }

  finish(): { message: AssistantMessage; usage: TokenUsage } {
    this.announce(this.calls.length);
    const toolCalls = this.calls.filter((call) => call?.id && call.name).map((call) => ({ ...call }));
    return {
      message: { role: "assistant", content: this.content || null, ...(toolCalls.length && { toolCalls }) },
      usage: this.usage,
    };
  }

  /** Announces every call before index `upTo` that hasn't been yet. */
  private announce(upTo: number): void {
    for (; this.announced < upTo; this.announced++) {
      const call = this.calls[this.announced];
      if (call?.id && call.name) this.onToolCall?.({ ...call });
    }
  }
}

/** A link without the `utm_source=openai` tag the search adds. */
export function withoutTracking(url: string): string {
  return url
    .replace(/([?&])utm_source=openai(&|$)/, (_m, lead: string, tail: string) => (tail ? lead : ""))
    .replace(/[?&]$/, "");
}

/**
 * OpenAI's hosted web search (Responses API). Search engines block automated browsers (Google's "unusual
 * traffic" page, DuckDuckGo's puzzles), so finding pages goes through the provider instead (ADR 0014).
 */
export class OpenAiWebSearch implements WebSearch {
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    private readonly model: string,
  ) {
    this.client = new OpenAI({ apiKey, maxRetries: 1, timeout: 90_000 });
  }

  async search(
    query: string,
    options: { instructions: string; domains?: string[]; country?: string },
    signal?: AbortSignal,
  ): Promise<WebSearchResult> {
    try {
      const response = await this.client.responses.create(
        {
          model: this.model,
          // Finding links needs searching, not deep thought: low effort keeps a search to seconds.
          ...(reasoningEffortFor(this.model, "low") && { reasoning: { effort: "low" as const } }),
          instructions: options.instructions,
          input: query,
          tools: [
            {
              type: "web_search",
              ...(options.domains?.length && { filters: { allowed_domains: options.domains } }),
              user_location: options.country
                ? { type: "approximate", country: options.country }
                : { type: "approximate" },
            },
          ],
        },
        { signal },
      );
      const sources = new Map<string, string>();
      for (const item of response.output) {
        if (item.type !== "message") continue;
        for (const part of item.content) {
          if (part.type !== "output_text") continue;
          for (const note of part.annotations) {
            if (note.type === "url_citation" && /^https?:\/\//.test(note.url)) {
              sources.set(withoutTracking(note.url), note.title);
            }
          }
        }
      }
      return {
        // Inline citations repeat each link as "([site](url))": the list already has it.
        text: response.output_text
          .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, "")
          .replace(/https?:\/\/\S+/g, (url) => withoutTracking(url))
          .replace(/\n{3,}/g, "\n\n")
          .trim(),
        sources: [...sources].map(([url, title]) => ({ url, title })),
        usage: { input: response.usage?.input_tokens ?? 0, output: response.usage?.output_tokens ?? 0 },
      };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      throw providerError("OpenAI web search", error instanceof OpenAI.APIError ? error.status : undefined);
    }
  }
}

/** OpenAI embeddings (small and cheap; only used to rank a person's memories). */
export class OpenAiEmbeddingModel implements EmbeddingModel {
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    private readonly model: string,
    baseURL?: string,
  ) {
    this.client = new OpenAI({ apiKey, baseURL, maxRetries: 1, timeout: 15_000 });
  }

  get id(): string {
    return this.model;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    try {
      const response = await this.client.embeddings.create({ model: this.model, input: texts }, { signal });
      return [...response.data].sort((a, b) => a.index - b.index).map((item) => item.embedding);
    } catch (error) {
      throw providerError("OpenAI embeddings", error instanceof OpenAI.APIError ? error.status : undefined);
    }
  }
}
