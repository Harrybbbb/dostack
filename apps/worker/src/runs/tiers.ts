import { type Capability } from "@agentos/contracts";
import { type DecisionQuestion } from "../models/types";

/**
 * How much thinking a step needs (ADR 0011), chosen by jev in the routing request: the same idea as the
 * Jev Codex Router, which picks a model tier and reasoning effort per call. jev judges; code owns policy.
 * - quick: the fast model (OPENAI_ACTION_MODEL), no reasoning: facts, short replies, simple lookups.
 * - careful: OPENAI_MODEL at its configured effort (the default, and what runs without jev).
 * - deep: OPENAI_MODEL with more reasoning effort, for hard problems.
 */
export const TIERS = ["quick", "careful", "deep"] as const;
export type Tier = (typeof TIERS)[number];

export const TIER_QUESTION: DecisionQuestion = {
  type: "choice",
  instructions:
    "How much thinking does answering or doing `objective` well need? Judge the work itself, not how short the request is.",
  criteria: {
    quick:
      "Little: a fact, a definition, a short reply, a simple lookup, or a few clear actions anyone could do without planning",
    careful:
      "Some: writing more than a few sentences, comparing options, several steps that depend on each other, or reviewing a small change",
    deep: "A lot: debugging, architecture, security, tricky reasoning or math, or reviewing a large or risky change",
  },
};

/** jev must be this sure before a step drops to the quick tier; anything less stays careful. */
export const QUICK_CONFIDENCE = 0.7;

/**
 * The tier a step actually gets. Reviewing pull requests, supervising code changes and filling in forms
 * never run on the quick tier (they need reasoning even when the request is short); desktop steps always use the fast
 * action model, so their tier doesn't matter.
 */
export function stepTier(capability: Capability, chosen: Tier | null): Tier {
  const tier = chosen ?? "careful";
  // Filling in someone's job application needs care even when the request is short ("apply to this").
  if ((capability === "GITHUB" || capability === "CLAUDE_CODE" || capability === "BROWSER") && tier === "quick") {
    return "careful";
  }
  return tier;
}

/** The reasoning effort a deep step asks for (reasoning models only; others ignore it). */
export const DEEP_EFFORT = "medium";
