import { z } from "zod";
import { pageSchema } from "./pagination";

export const meSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  displayName: z.string(),
  createdAt: z.iso.datetime(),
});

export type Me = z.infer<typeof meSchema>;

/**
 * A signed-in session as shown to its owner. Never includes the session
 * token: sessions are revoked by id through the API.
 */
export const sessionInfoSchema = z.object({
  id: z.uuid(),
  client: z.enum(["web", "cli", "unknown"]),
  userAgent: z.string().nullable(),
  ipAddress: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastActiveAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  current: z.boolean(),
});

export const sessionListSchema = pageSchema(sessionInfoSchema);

export type SessionInfo = z.infer<typeof sessionInfoSchema>;

/** User agent prefix sent by the DoStack CLI; used to label CLI sessions. */
export const CLI_USER_AGENT_PREFIX = "agentos-cli/";

/** OAuth `client_id` the CLI uses for the device authorization grant. */
export const CLI_CLIENT_ID = "agentos-cli";
