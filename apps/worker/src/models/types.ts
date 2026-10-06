/**
 * Provider-neutral shapes persisted in task state. Kept independent of the
 * OpenAI SDK's types so a stored transcript survives SDK upgrades.
 */
export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON arguments as produced by the model. */
  arguments: string;
}

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export type AssistantMessage = Extract<ChatMessage, { role: "assistant" }>;

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface TokenUsage {
  input: number;
  output: number;
}

export interface ChatInput {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  signal?: AbortSignal;
  /**
   * Called once per tool call as soon as its arguments are complete, while the rest of the reply is still
   * being generated (streaming). Every announced call is also in the returned message. Models that don't
   * stream may never call it; callers must treat it as an optimisation only.
   */
  onToolCall?: (call: ToolCall) => void;
  /** Overrides the model's configured reasoning effort for this request (reasoning models only). */
  effort?: "minimal" | "low" | "medium" | "high";
}

export interface ChatModel {
  complete(input: ChatInput): Promise<{
    message: AssistantMessage;
    usage: TokenUsage;
  }>;
}

export interface WebSearchResult {
  /** What the search found, written up by the model (titles, companies, links). */
  text: string;
  /** Pages the answer cites, from the provider's own citations (never invented by the model). */
  sources: { title: string; url: string }[];
  usage: TokenUsage;
}

/** Web search through the model provider (OpenAI's web_search tool, ADR 0014). */
export interface WebSearch {
  search(
    query: string,
    options: { instructions: string; domains?: string[]; country?: string },
    signal?: AbortSignal,
  ): Promise<WebSearchResult>;
}

/** Text embeddings, used to rank remembered facts by relevance (ADR 0010). */
export interface EmbeddingModel {
  /** Identifies the vector space; vectors from different models are never compared. */
  readonly id: string;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

/** Instructions may be structured: the question in one field, the data it refers to in others. */
export type DecisionInstructions = string | Record<string, unknown>;

export type DecisionQuestion =
  | { type: "noul"; instructions: DecisionInstructions; criteria?: { true: string; false: string } }
  /** Up to 255 options; null when an option needs no description. */
  | { type: "choice"; instructions: DecisionInstructions; criteria: Record<string, string | null> }
  | { type: "score"; instructions: DecisionInstructions; criteria: Record<string, string> };

export type DecisionAnswer =
  | { type: "noul"; noul: number }
  | { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: "score"; score: number; probabilities: Record<string, number>; confidence: number };

/** Structured judgments (TypeSafe System One / jev). */
export interface DecisionModel {
  ask(
    state: string | Record<string, unknown>,
    questions: Record<string, DecisionQuestion>,
  ): Promise<{ answers: Record<string, DecisionAnswer>; usage: TokenUsage }>;
}

/**
 * A provider failure. `message` is what people see on the run: plain language, no provider or
 * configuration names. `detail` is for operators and only ever goes to the worker log.
 * Raw provider error bodies are never surfaced.
 */
export class ModelError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
    readonly detail: string = message,
  ) {
    super(message);
    this.name = "ModelError";
  }
}

export function providerError(provider: string, status: number | undefined): ModelError {
  const fix = "Ask whoever runs DoStack to check its setup.";
  if (status === 401 || status === 403)
    return new ModelError(
      `The agent's AI service rejected its credentials. ${fix}`,
      false,
      `${provider} rejected the API key (HTTP ${status}). Check it in .env.`,
    );
  if (status === 404)
    return new ModelError(
      `The agent's AI service is misconfigured. ${fix}`,
      false,
      `${provider} doesn't recognise the configured model. Check the model name in .env.`,
    );
  if (status === 429)
    return new ModelError(
      "The agent's AI service is busy right now. Try again shortly.",
      true,
      `${provider} is rate limiting requests.`,
    );
  if (status !== undefined && status >= 500)
    return new ModelError(
      "The agent's AI service is temporarily unavailable. Try again shortly.",
      true,
      `${provider} returned HTTP ${status}.`,
    );
  if (status === undefined)
    return new ModelError(
      "The agent couldn't reach its AI service. Try again shortly.",
      true,
      `Could not reach ${provider}.`,
    );
  return new ModelError(
    `The agent's AI service rejected the request. ${fix}`,
    false,
    `${provider} returned HTTP ${status}.`,
  );
}
