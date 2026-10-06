import { z } from "zod";
import { pageSchema } from "./pagination";

export const workspaceRoleSchema = z.enum(["OWNER", "ADMIN", "MEMBER"]);
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;

/** Roles that can be granted through the API. Ownership is never assignable. */
export const assignableRoleSchema = z.enum(["ADMIN", "MEMBER"]);

/** 3–48 chars, lowercase letters, digits and inner hyphens. */
export const workspaceSlugSchema = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,46})[a-z0-9]$/, "Use 3–48 lowercase letters, numbers, or hyphens.")
  .refine((slug) => !slug.includes("--"), "Slugs cannot contain consecutive hyphens.");

export const workspaceNameSchema = z.string().trim().min(1, "Name is required.").max(64, "Use at most 64 characters.");

export const createWorkspaceRequestSchema = z.object({
  name: workspaceNameSchema,
  slug: workspaceSlugSchema.optional(),
});
export type CreateWorkspaceRequest = z.infer<typeof createWorkspaceRequestSchema>;

export const workspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  /** The calling user's role in this workspace. */
  role: workspaceRoleSchema,
  /** Agents may run Mac scripts without asking first (owner's choice, off by default). */
  autoApproveScripts: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

/** Workspace settings only the owner can change. */
export const updateWorkspaceRequestSchema = z.strictObject({
  autoApproveScripts: z.boolean(),
});
export type UpdateWorkspaceRequest = z.infer<typeof updateWorkspaceRequestSchema>;

export const workspaceListSchema = pageSchema(workspaceSchema);

export const workspaceMemberSchema = z.object({
  userId: z.uuid(),
  email: z.email(),
  displayName: z.string(),
  role: workspaceRoleSchema,
  joinedAt: z.iso.datetime(),
});
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;

export const workspaceMemberListSchema = pageSchema(workspaceMemberSchema);

export const addMemberRequestSchema = z.object({
  email: z.email().transform((email) => email.toLowerCase()),
  role: assignableRoleSchema.default("MEMBER"),
});
export type AddMemberRequest = z.infer<typeof addMemberRequestSchema>;

export const updateMemberRequestSchema = z.object({ role: assignableRoleSchema });
export type UpdateMemberRequest = z.infer<typeof updateMemberRequestSchema>;

/** Slug derived from a display name; callers add a suffix if it is taken. */
export function slugify(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return base.length >= 3 ? base : `workspace${base ? `-${base}` : ""}`;
}
