import { RUNNER_ONLINE_MS, type RunnerCapability } from "@agentos/contracts";
import { type Prisma, type PrismaClient } from "@agentos/db";
import { type CapabilityDefinition, type Tool, type ToolContext, ToolError } from "./types";

export interface RemoteOptions {
  prisma: Pick<PrismaClient, "runner" | "runnerAction">;
  /** Whether the worker may run this capability itself when no runner is online. */
  allowLocal: boolean;
  /** How long a runner may take once it has claimed an action. */
  actionTimeoutMs: number;
  /** How long to wait for any runner to pick an action up. */
  claimTimeoutMs?: number;
  pollMs?: number;
}

const DEFAULT_CLAIM_TIMEOUT_MS = 60_000;

export async function onlineRunner(
  prisma: RemoteOptions["prisma"],
  workspaceId: string,
  capability: RunnerCapability,
): Promise<{ id: string; name: string; platform: string | null } | null> {
  // Workspace-independent checks (e.g. the worker's own runtime report) have no workspace to look in.
  if (!workspaceId) return null;
  return prisma.runner.findFirst({
    where: {
      workspaceId,
      revokedAt: null,
      lastSeenAt: { gt: new Date(Date.now() - RUNNER_ONLINE_MS) },
      capabilities: { has: capability },
    },
    select: { id: true, name: true, platform: true },
    orderBy: { lastSeenAt: "desc" },
  });
}

/**
 * Hands one tool call to a runner and waits for the result. Runs only after
 * the executor has handled approvals, so a runner never acts unapproved.
 */
export async function dispatchToRunner(
  options: RemoteOptions,
  capability: RunnerCapability,
  tool: string,
  args: unknown,
  context: ToolContext,
  /** Stored in place of `args` once the action is over, for arguments that mustn't stay (a resume file). */
  scrub?: unknown,
): Promise<string> {
  if (scrub === undefined) return poll(options, capability, tool, args, context);
  let actionId: string | undefined;
  try {
    return await poll(options, capability, tool, args, context, async (id) => {
      actionId = id;
    });
  } finally {
    if (actionId) {
      await options.prisma.runnerAction
        .update({ where: { id: actionId }, data: { args: scrub as Prisma.InputJsonValue } })
        .catch(() => undefined);
    }
  }
}

async function poll(
  options: RemoteOptions,
  capability: RunnerCapability,
  tool: string,
  args: unknown,
  context: ToolContext,
  created?: (id: string) => Promise<void>,
): Promise<string> {
  const action = await options.prisma.runnerAction.create({
    data: {
      workspaceId: context.workspaceId,
      runId: context.runId,
      taskId: context.taskId,
      capability,
      tool,
      args: args as Prisma.InputJsonValue,
    },
  });
  await created?.(action.id);
  const pollMs = options.pollMs ?? 500;
  const claimDeadline = Date.now() + (options.claimTimeoutMs ?? DEFAULT_CLAIM_TIMEOUT_MS);
  let finishDeadline: number | null = null;
  const expire = (reason: string) =>
    options.prisma.runnerAction.updateMany({
      where: { id: action.id, status: { in: ["PENDING", "CLAIMED"] } },
      data: { status: "EXPIRED", error: reason, finishedAt: new Date() },
    });

  for (;;) {
    if (context.signal.aborted) {
      await expire("The run was stopped.");
      throw new ToolError("The run was stopped.");
    }
    const row = await options.prisma.runnerAction.findUniqueOrThrow({
      where: { id: action.id },
      select: { status: true, output: true, error: true, claimedAt: true },
    });
    if (row.status === "SUCCEEDED") return row.output ?? "Done.";
    if (row.status === "FAILED") throw new ToolError(row.error ?? "The runner reported a failure.");
    if (row.status === "EXPIRED") throw new ToolError(row.error ?? "The action expired.");
    if (row.status === "PENDING" && Date.now() > claimDeadline) {
      await expire("No runner picked this up.");
      throw new ToolError("No runner picked this action up in time. Check that `dostack runner start` is running.");
    }
    if (row.status === "CLAIMED") {
      finishDeadline ??= Date.now() + options.actionTimeoutMs;
      if (Date.now() > finishDeadline) {
        await expire("The runner didn't finish in time.");
        throw new ToolError("The runner didn't finish this action in time.");
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * Wraps a local capability so its tools run on the workspace's online runner
 * when there is one, and on the worker itself otherwise (if allowed).
 * `localOnly` tools (e.g. jev reviews) always run in the worker.
 *
 * A capability with platform variants (DESKTOP, ADR 0015) resolves to the online runner's platform, so a
 * Windows runner gets the Windows tools even when the worker is on a Mac (or Linux).
 */
export function runnerAware(
  base: CapabilityDefinition & { id: RunnerCapability },
  options: RemoteOptions,
  localOnly: readonly string[] = [],
): CapabilityDefinition {
  const capability = base.id;
  const what = capability === "DESKTOP" ? "desktop work" : "Claude Code";
  const unavailableReason = async (context: { workspaceId: string }) => {
    if (await onlineRunner(options.prisma, context.workspaceId, capability)) return null;
    if (options.allowLocal) {
      const reason = await base.unavailableReason(context);
      return reason ? `${reason} (Or start a runner with \`dostack runner start\` on a machine that can.)` : null;
    }
    return `No runner is online for this. Run \`dostack runner start\` on the machine that should do ${capability === "DESKTOP" ? "desktop work" : "coding work"}.`;
  };

  const wrap = (definition: CapabilityDefinition): CapabilityDefinition => {
    const tools = definition.tools.map((tool): Tool<never> => {
      if (localOnly.includes(tool.name)) return tool;
      const wrapped: Tool<unknown> = {
        ...(tool as unknown as Tool<unknown>),
        execute: async (args, context) => {
          if (await onlineRunner(options.prisma, context.workspaceId, capability)) {
            return dispatchToRunner(options, capability, tool.name, args, context);
          }
          // The worker only does what its own machine can: never a Windows action on a Mac, or the reverse.
          if (
            options.allowLocal &&
            (await definition.unavailableReason({ workspaceId: context.workspaceId })) === null
          ) {
            return (tool as unknown as Tool<unknown>).execute(args, context);
          }
          throw new ToolError(
            `No runner is online for ${what}. Run \`dostack runner start\` on the machine that should do it.`,
          );
        },
      };
      return wrapped as unknown as Tool<never>;
    });
    return { ...definition, tools, unavailableReason, resolve: undefined, forPlatform: undefined };
  };

  const wrapped = wrap(base);
  const variants = new Map<CapabilityDefinition, CapabilityDefinition>();
  return {
    ...wrapped,
    resolve: async (context) => {
      if (!base.forPlatform) return wrapped;
      const runner = await onlineRunner(options.prisma, context.workspaceId, capability);
      // Without a runner the worker does the work: its own desktop's tools (the base).
      const definition = runner?.platform ? base.forPlatform(runner.platform) : base;
      if (definition === base) return wrapped;
      if (!variants.has(definition)) variants.set(definition, wrap(definition));
      return variants.get(definition)!;
    },
  };
}
