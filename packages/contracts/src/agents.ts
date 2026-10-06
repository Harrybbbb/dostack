import { z } from "zod";
import { pageQuerySchema, pageSchema } from "./pagination";

/**
 * An agent is a name and a description of its job. Everything else (which
 * model to use, which built-in capability: desktop, GitHub, Claude Code) is
 * decided by the platform at run time from the description. See ADR 0005.
 */

// ─── Requests ───────────────────────────────────────────────────────────────

export const AGENT_DESCRIPTION_MAX = 2_000;

export const agentNameSchema = z.string().trim().min(1, "Name is required.").max(80, "Use at most 80 characters.");
export const agentDescriptionSchema = z
  .string()
  .trim()
  .min(1, "Describe what this agent does.")
  .max(AGENT_DESCRIPTION_MAX, `Use at most ${AGENT_DESCRIPTION_MAX.toLocaleString("en")} characters.`);

export const createAgentRequestSchema = z.strictObject({
  name: agentNameSchema,
  description: agentDescriptionSchema,
});
export type CreateAgentRequest = z.output<typeof createAgentRequestSchema>;

/**
 * Partial update. Changing the description creates a new version (it is what
 * drives the agent's behaviour); renaming does not. `expectedVersion` guards
 * against overwriting someone else's newer edit.
 */
export const updateAgentRequestSchema = z
  .strictObject({
    name: agentNameSchema.optional(),
    description: agentDescriptionSchema.optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .refine((body) => body.name !== undefined || body.description !== undefined, "Provide a name or a description.");
export type UpdateAgentRequest = z.output<typeof updateAgentRequestSchema>;

/** Copies an agent into a new agent owned by the caller. */
export const duplicateAgentRequestSchema = z
  .strictObject({ name: agentNameSchema.optional() })
  .optional()
  .transform((body) => body ?? {});
export type DuplicateAgentRequest = z.output<typeof duplicateAgentRequestSchema>;

export const AGENT_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
export const agentStatusSchema = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof agentStatusSchema>;

export const AGENT_SORTS = ["updated", "created", "name"] as const;
export type AgentSort = (typeof AGENT_SORTS)[number];

export const agentListQuerySchema = pageQuerySchema.extend({
  /** Case-insensitive substring match on the agent name. */
  q: z
    .string()
    .trim()
    .max(80)
    .optional()
    .transform((q) => q || undefined),
  status: z.enum([...AGENT_STATUSES, "ALL"]).default("ACTIVE"),
  /** `updated` and `created` are newest first; `name` is A→Z. */
  sort: z.enum(AGENT_SORTS).default("updated"),
});
export type AgentListQuery = z.infer<typeof agentListQuerySchema>;

// ─── Responses ──────────────────────────────────────────────────────────────

export const agentActorSchema = z.object({ id: z.uuid(), displayName: z.string() });
export type AgentActor = z.infer<typeof agentActorSchema>;

export const agentSchema = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  name: z.string(),
  description: z.string(),
  status: agentStatusSchema,
  /** Increases whenever the description changes. Runs record the version they used. */
  version: z.number().int().positive(),
  /** Null when the creator's account was deleted. */
  createdBy: agentActorSchema.nullable(),
  /** Whether the caller may edit, archive, or restore this agent. */
  canEdit: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  archivedAt: z.iso.datetime().nullable(),
});
export type Agent = z.infer<typeof agentSchema>;

export const agentListSchema = pageSchema(agentSchema);

export const agentVersionSchema = z.object({
  version: z.number().int().positive(),
  description: z.string(),
  createdBy: agentActorSchema.nullable(),
  createdAt: z.iso.datetime(),
});
export type AgentVersion = z.infer<typeof agentVersionSchema>;

export const agentVersionListSchema = pageSchema(agentVersionSchema);
