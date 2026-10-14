import { type Capability, CAPABILITY_INFO, CAPABILITIES } from "@agentos/contracts";
import { z } from "zod";
import { QUICK_CONFIDENCE, type Tier, TIER_QUESTION, TIERS } from "./tiers";
import {
  type ChatModel,
  type DecisionAnswer,
  type DecisionModel,
  type DecisionQuestion,
  type TokenUsage,
} from "../models/types";

export interface PlannedTask {
  key: string;
  title: string;
  objective: string;
  capability: Capability;
  dependsOn: string[];
}

export interface RoutingResult {
  capability: Capability;
  confidence: number | null;
  multiStep: boolean;
  via: "jev" | "openai";
  usage: { typesafe?: TokenUsage; openai?: TokenUsage };
  /** How much thinking the work needs (jev only; null means the default, careful). */
  tier: Tier | null;
  /** Answers to the extra questions asked along with routing (jev only). */
  extra?: Record<string, DecisionAnswer | undefined>;
}

export const MAX_PLANNED_TASKS = 8;
const MULTI_STEP_THRESHOLD = 0.6;

/**
 * Decides which capability the run needs and whether it should be split into
 * steps. jev (System One) answers both as typed, confidence-scored questions;
 * without a TypeSafe key, OpenAI picks the capability and the run is a single step.
 */
export async function route(
  input: { description: string; objective: string; available: Capability[] },
  models: { decision: DecisionModel | null; chat: ChatModel },
  /** More questions for the same jev request (speculative fan-out: they cost no extra round trip). */
  extra?: { state: Record<string, unknown>; questions: Record<string, DecisionQuestion> },
): Promise<RoutingResult> {
  const criteria = Object.fromEntries(input.available.map((id) => [id, CAPABILITY_INFO[id].description]));
  if (models.decision) {
    const { answers, usage } = await models.decision.ask(
      { agent_description: input.description, objective: input.objective, ...extra?.state },
      {
        ...extra?.questions,
        capability: {
          type: "choice",
          instructions: "Which capability does this agent need to accomplish the objective?",
          criteria,
        },
        // Only a plan that spans capabilities is kept (run-engine.ts), so that is all worth asking: a
        // request with several actions in one capability ("create a folder, open it in VS Code") runs
        // as one step without the planning call.
        effort: TIER_QUESTION,
        // GENERAL never counts: writing, answering and explaining happen in any step, so "write a poem and
        // list my files" is one DESKTOP step, not a plan (planning costs seconds the person waits through).
        multi_step: {
          type: "noul",
          instructions:
            "Does the objective need two or more of the listed capabilities other than GENERAL? Writing, answering, explaining or suggesting never counts as a capability of its own: every capability can do that.",
          criteria: {
            true: "Needs two or more different acting capabilities, e.g. read a GitHub pull request then create a note on the Mac",
            false:
              "One capability can do all of it (plus any writing or answering), even if that takes several actions",
          },
        },
      },
    );
    const choice = answers.capability;
    const multi = answers.multi_step;
    const effort = answers.effort;
    // Unsure about "quick" means careful: a slow right answer beats a fast wrong one.
    const tier =
      effort?.type !== "choice" || !(TIERS as readonly string[]).includes(effort.choice)
        ? null
        : effort.choice === "quick" && effort.confidence < QUICK_CONFIDENCE
          ? "careful"
          : (effort.choice as Tier);
    const picked = choice?.type === "choice" ? choice.choice : undefined;
    const capability = (input.available as string[]).includes(picked ?? "") ? (picked as Capability) : "GENERAL";
    return {
      capability,
      confidence: choice?.type === "choice" ? choice.confidence : null,
      multiStep: multi?.type === "noul" ? multi.noul >= MULTI_STEP_THRESHOLD : false,
      tier,
      via: "jev",
      usage: { typesafe: usage },
      ...(extra && { extra: Object.fromEntries(Object.keys(extra.questions).map((id) => [id, answers[id]])) }),
    };
  }

  const { message, usage } = await models.chat.complete({
    messages: [
      {
        role: "system",
        content: `Pick the single best capability for the task. Reply with only its id.\n${input.available
          .map((id) => `${id}: ${CAPABILITY_INFO[id].description}`)
          .join("\n")}`,
      },
      { role: "user", content: `Agent: ${input.description}\nObjective: ${input.objective}` },
    ],
  });
  const reply = (message.content ?? "").toUpperCase();
  const capability = input.available.find((id) => reply.includes(id)) ?? "GENERAL";
  return { capability, confidence: null, multiStep: false, tier: null, via: "openai", usage: { openai: usage } };
}

const planSchema = z.object({
  tasks: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9_-]{1,20}$/),
        title: z.string().trim().min(1).max(120),
        objective: z.string().trim().min(1).max(2_000),
        capability: z.enum(CAPABILITIES),
        dependsOn: z.array(z.string()).default([]),
      }),
    )
    .min(1)
    .max(MAX_PLANNED_TASKS),
});

/** Checks keys are unique, dependencies exist, capabilities are available, and there are no cycles. */
export function validatePlan(tasks: PlannedTask[], available: Capability[]): string | null {
  const keys = new Set(tasks.map((t) => t.key));
  if (keys.size !== tasks.length) return "duplicate task keys";
  for (const task of tasks) {
    if (!available.includes(task.capability)) return `capability ${task.capability} is not available`;
    for (const dep of task.dependsOn) if (!keys.has(dep) || dep === task.key) return `bad dependency ${dep}`;
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const visit = (key: string): boolean => {
    if (done.has(key)) return true;
    if (visiting.has(key)) return false;
    visiting.add(key);
    for (const dep of byKey.get(key)?.dependsOn ?? []) if (!visit(dep)) return false;
    visiting.delete(key);
    done.add(key);
    return true;
  };
  return tasks.every((t) => visit(t.key)) ? null : "the plan has a dependency cycle";
}

/**
 * Asks OpenAI for a small task graph. Returns null when the model doesn't
 * produce a valid plan, in which case the run proceeds as a single task.
 */
export async function plan(
  input: { description: string; objective: string; available: Capability[] },
  chat: ChatModel,
  signal?: AbortSignal,
): Promise<{ tasks: PlannedTask[] | null; usage: TokenUsage }> {
  const { message, usage } = await chat.complete({
    signal,
    messages: [
      {
        role: "system",
        content: [
          "Break the objective into as few concrete steps as possible (at most 8) and call submit_plan once.",
          "Only split work that needs different capabilities; one capability can do several things in a single step. Don't add steps just to open an app.",
          "Each step uses exactly one capability. Use dependsOn when a step needs another step's result; independent steps run in parallel.",
          "Never add a step just to ask the person something or confirm details: steps can't wait for answers, so they use sensible defaults.",
          "Plan only what the objective asks. An earlier request given as context was already handled: never add steps for it.",
          "Never add steps the person didn't ask for: no strategy or research write-ups, notes, trackers, drafts, cover letters, emails or outreach, follow-ups, reminders or calendar events unless the objective asks for exactly that. Never make up email addresses or other contact details.",
          "Finding something and acting on it in the same app is one step (find job openings and apply to them is one BROWSER step).",
          "Capabilities:",
          ...input.available.map((id) => `- ${id}: ${CAPABILITY_INFO[id].description}`),
        ].join("\n"),
      },
      { role: "user", content: `Agent: ${input.description}\nObjective: ${input.objective}` },
    ],
    tools: [
      {
        name: "submit_plan",
        description: "Submit the plan.",
        parameters: z.toJSONSchema(planSchema) as Record<string, unknown>,
      },
    ],
  });
  const call = message.toolCalls?.find((c) => c.name === "submit_plan");
  if (!call) return { tasks: null, usage };
  let raw: unknown;
  try {
    raw = JSON.parse(call.arguments);
  } catch {
    return { tasks: null, usage };
  }
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success || validatePlan(parsed.data.tasks, input.available)) return { tasks: null, usage };
  return { tasks: parsed.data.tasks, usage };
}
