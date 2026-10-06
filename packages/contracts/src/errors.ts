import { z } from "zod";

/** Consistent error envelope returned by every API error response. */
export const apiErrorSchema = z.object({
  error: z.object({
    /** Machine-readable, stable code such as `NOT_FOUND` or `VALIDATION_FAILED`. */
    code: z.string(),
    message: z.string(),
    requestId: z.string().optional(),
    details: z.unknown().optional(),
  }),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
