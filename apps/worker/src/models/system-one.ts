import { z } from "zod";
import { type ProviderHealth } from "./provider-health";
import {
  type DecisionAnswer,
  type DecisionModel,
  type DecisionQuestion,
  providerError,
  type TokenUsage,
} from "./types";

const probabilities = z.record(z.string(), z.number());
const answerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("noul"), noul: z.number().min(0).max(1) }),
  z.object({ type: z.literal("choice"), choice: z.string(), probabilities, confidence: z.number().min(0).max(1) }),
  z.object({ type: z.literal("score"), score: z.number(), probabilities, confidence: z.number().min(0).max(1) }),
]);
const responseSchema = z.object({
  model: z.string(),
  answers: z.record(z.string(), answerSchema),
  usage: z.object({ input_tokens: z.number().int().min(0), output_tokens: z.number().int().min(0) }).optional(),
});

/**
 * TypeSafe System One ("jev"): typed, confidence-scored answers.
 * POST {base}/v1/systemone with `{ state, model, questions }`.
 */
export class SystemOneDecisionModel implements DecisionModel {
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly health?: ProviderHealth,
  ) {}

  async ask(
    state: string | Record<string, unknown>,
    questions: Record<string, DecisionQuestion>,
  ): Promise<{ answers: Record<string, DecisionAnswer>; usage: TokenUsage }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/v1/systemone`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ state, model: this.model, questions }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw providerError("TypeSafe", undefined);
    }
    this.health?.record("typesafe", response.ok ? "ok" : response.status);
    if (!response.ok) throw providerError("TypeSafe", response.status === 529 ? 503 : response.status);
    const parsed = responseSchema.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw providerError("TypeSafe", 502);
    for (const id of Object.keys(questions)) {
      if (!parsed.data.answers[id]) throw providerError("TypeSafe", 502);
    }
    return {
      answers: parsed.data.answers,
      usage: { input: parsed.data.usage?.input_tokens ?? 0, output: parsed.data.usage?.output_tokens ?? 0 },
    };
  }
}
