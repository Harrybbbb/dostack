import { apiErrorSchema } from "@agentos/contracts";
import { z } from "zod";

export class ApiRequestError extends Error {
  constructor(
    message: string,
    /** HTTP status, or null when the API could not be reached at all. */
    readonly status: number | null,
    readonly code: string,
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export interface ApiRequestOptions<T> {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Response schema. Omit for endpoints that return no content. */
  schema?: z.ZodType<T>;
  /** Non-2xx statuses whose body is still a valid `schema` payload (e.g. 503 from /health). */
  acceptStatuses?: number[];
  signal?: AbortSignal;
}

// Better Auth endpoints return `{ code, message }` or OAuth-style `{ error, error_description }`.
const betterAuthErrorSchema = z.object({ code: z.string(), message: z.string() });
const oauthErrorSchema = z.object({ error: z.string(), error_description: z.string().optional() });

function errorFrom(status: number, body: unknown, requestId?: string): ApiRequestError {
  const envelope = apiErrorSchema.safeParse(body);
  if (envelope.success) {
    const { code, message, details } = envelope.data.error;
    return new ApiRequestError(message, status, code, envelope.data.error.requestId ?? requestId, details);
  }
  const auth = betterAuthErrorSchema.safeParse(body);
  if (auth.success) return new ApiRequestError(auth.data.message, status, auth.data.code, requestId);
  const oauth = oauthErrorSchema.safeParse(body);
  if (oauth.success) {
    return new ApiRequestError(oauth.data.error_description ?? oauth.data.error, status, oauth.data.error, requestId);
  }
  return new ApiRequestError(`The API responded with HTTP ${status}.`, status, `HTTP_${status}`, requestId);
}

/**
 * Calls the API through the same-origin /v1 proxy and validates the response.
 * API responses are treated as untrusted input: an unexpected shape is an
 * error, not data.
 */
export async function apiRequest<T = void>(path: string, options: ApiRequestOptions<T> = {}): Promise<T> {
  const { method = "GET", body, schema, acceptStatuses, signal } = options;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      signal,
      credentials: "same-origin",
      headers: { accept: "application/json", ...(body !== undefined && { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiRequestError("Could not reach the DoStack API.", null, "NETWORK_ERROR");
  }

  const requestId = response.headers.get("x-request-id") ?? undefined;
  const text = await response.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }

  if (!response.ok && !acceptStatuses?.includes(response.status)) throw errorFrom(response.status, json, requestId);
  if (!schema) return undefined as T;

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiRequestError(
      "The API returned a response in an unexpected format.",
      response.status,
      "INVALID_RESPONSE",
      requestId,
    );
  }
  return parsed.data;
}

/** GET shorthand. */
export function apiGet<T>(
  path: string,
  schema: z.ZodType<T>,
  options: Omit<ApiRequestOptions<T>, "schema" | "method"> = {},
) {
  return apiRequest(path, { ...options, schema });
}

export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiRequestError && error.status === 401;
}
