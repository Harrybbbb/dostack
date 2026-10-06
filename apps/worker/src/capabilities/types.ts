import { type Capability } from "@agentos/contracts";
import { type z } from "zod";

export interface ToolContext {
  runId: string;
  taskId: string;
  workspaceId: string;
  /** Who started the run (their resume, ADR 0014); null for runs without a person. */
  userId?: string | null;
  /** For an approved outward call: the details the person approved (as `prepare` built them). */
  approved?: Record<string, unknown>;
  /** For an approved outward call: the note the person added when approving, if any. */
  approvalNote?: string | null;
  /** Aborted when the run is cancelled or times out. */
  signal: AbortSignal;
  /** Appends a progress event to the run's log. */
  emit(type: string, payload: Record<string, unknown>): Promise<void>;
  /** Adds provider token usage to the run (for tools that call models themselves). */
  recordUsage(provider: "openai" | "typesafe", usage: { input: number; output: number }): Promise<void>;
}

/**
 * A tool the model may call, by what it does:
 * - `read` looks without changing anything; runs automatically.
 * - `local` only adds or opens something on the user's own machine (open an
 *   app, create a note or reminder); nothing leaves the machine and nothing is
 *   overwritten or deleted. Runs automatically and is shown in the run log.
 * - `outward` is risky or reaches beyond the machine (arbitrary scripts,
 *   GitHub comments, code changes) and always waits for a person to approve
 *   the exact action first (ADR 0005, ADR 0008).
 */
export interface Tool<Args = unknown> {
  name: string;
  description: string;
  schema: z.ZodType<Args>;
  effect: "read" | "local" | "outward";
  /**
   * An outward tool the workspace owner may choose to run without asking (only run_applescript today,
   * via the workspace's "Run Mac scripts without asking" setting). GitHub posts, code changes and
   * run_powershell (a whole shell) never are.
   */
  ownerCanTrust?: boolean;
  /** Even when trusted, these arguments still need approval (e.g. a script that runs shell commands). */
  alwaysAsk?(args: Args): boolean;
  /** Refuses a call outright, before any approval, with a reason for the agent (e.g. reading credentials). */
  guard?(args: Args): string | null;
  /** What the approver sees: a one-line summary plus the exact details. */
  describe(args: Args): { summary: string; details: Record<string, unknown> };
  /**
   * Outward tools only: builds the approval from the live state (the whole form as it is on the page) rather
   * than from the arguments. Throwing a ToolError refuses the call before anyone is asked (e.g. required fields
   * are still empty). The approved details come back in `context.approved` when the call runs.
   */
  prepare?(
    args: Args,
    context: ToolContext,
  ): Promise<{ summary: string; details: Record<string, unknown>; preApproved?: boolean }>;
  /**
   * The tool acts on an approval note itself (`context.approvalNote`), e.g. applies it before sending. Otherwise
   * the note is handed to the agent after the action ran. `preApproved` from `prepare` is only for a call that
   * carries out exactly what the person already approved with a note, checked in code; it's recorded as approved.
   */
  handlesApprovalNote?: boolean;
  execute(args: Args, context: ToolContext): Promise<string>;
}

export interface CapabilityContext {
  workspaceId: string;
}

export interface CapabilityDefinition {
  id: Capability;
  /** Instructions added to the system prompt for tasks using this capability. */
  instructions: string;
  tools: Tool<never>[];
  /** Overrides the run's step and token limits for this capability's steps. */
  limits?: { maxSteps?: number; maxTokens?: number };
  /**
   * Results that go stale (a page read is only true until the next action): all but the latest `keepLatest`
   * are shortened in what the model reads, except those of the `keep` tools. The stored transcript stays whole.
   */
  staleResults?: { keepLatest: number; keep: string[] };
  /** Null when usable here; otherwise a plain-language reason (e.g. "needs a Mac or a Windows PC"). */
  unavailableReason(context: CapabilityContext): Promise<string | null>;
  /**
   * DESKTOP (ADR 0015): the same capability for a machine on another platform (a runner's reported
   * platform, e.g. "windows"), with that machine's tools and instructions.
   */
  forPlatform?(platform: string): CapabilityDefinition;
  /** The definition for the machine that will do this workspace's work right now; absent means this one. */
  resolve?(context: CapabilityContext): Promise<CapabilityDefinition>;
}

/** The capability as it applies to this workspace's work now (DESKTOP: the Mac or the Windows tools). */
export async function resolveCapability(
  capability: CapabilityDefinition,
  context: CapabilityContext,
): Promise<CapabilityDefinition> {
  return (await capability.resolve?.(context)) ?? capability;
}

/** Erases the argument type so tools can be listed together. */
export function defineTool<Args>(tool: Tool<Args>): Tool<never> {
  return tool as unknown as Tool<never>;
}

/** A tool failure with a message safe to show the model and the user. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

/**
 * A problem with how a service is connected or set up (not connected, access revoked, an API turned off),
 * not with this request. The step stops with this message instead of the model working around it: nothing
 * it could do would help, and people need to see exactly what to fix.
 */
export class SetupError extends ToolError {}

export const MAX_TOOL_OUTPUT = 8_000;

export function truncate(text: string, max = MAX_TOOL_OUTPUT): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… [truncated ${text.length - max} characters]`;
}
