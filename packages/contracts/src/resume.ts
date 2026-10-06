import { z } from "zod";

// ─── Resume (ADR 0014) ──────────────────────────────────────────────────────

/** Largest resume file accepted, in bytes. */
export const RESUME_MAX_BYTES = 5 * 1024 * 1024;

export const RESUME_TYPES = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "text/plain": "Text",
} as const;
export type ResumeContentType = keyof typeof RESUME_TYPES;
export const resumeContentTypeSchema = z.enum(Object.keys(RESUME_TYPES) as [ResumeContentType, ...ResumeContentType[]]);

/** The content type for a file name's extension, or null when the format isn't supported. */
export function resumeContentType(fileName: string): ResumeContentType | null {
  const extension = fileName.toLowerCase().split(".").pop();
  if (extension === "pdf") return "application/pdf";
  if (extension === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (extension === "txt" || extension === "md") return "text/plain";
  return null;
}

const fileNameSchema = z
  .string()
  .trim()
  .min(1, "Name the file.")
  .max(200, "Use a shorter file name.")
  .refine(
    (name) => !/[\\/]/.test(name) && [...name].every((c) => c.charCodeAt(0) >= 32),
    "Use a plain file name, without folders.",
  );

export const uploadResumeRequestSchema = z.strictObject({
  fileName: fileNameSchema,
  contentType: resumeContentTypeSchema,
  /** The file, base64-encoded. */
  data: z
    .string()
    .min(1, "The file is empty.")
    .max(Math.ceil(RESUME_MAX_BYTES / 3) * 4 + 4, "Use a file of at most 5 MB.")
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, "The file must be base64-encoded."),
});
export type UploadResumeRequest = z.infer<typeof uploadResumeRequestSchema>;

/** The stored resume as its owner sees it. The file itself is never sent back. */
export const resumeSchema = z.object({
  fileName: z.string(),
  contentType: resumeContentTypeSchema,
  size: z.number().int().min(0),
  /** The start of the text read from the file, so people can check it was read correctly. */
  preview: z.string(),
  /** Paused runs that were waiting for this resume and continue now (on upload only). */
  resumedRuns: z.number().int().min(0).optional(),
  updatedAt: z.iso.datetime(),
});
export type Resume = z.infer<typeof resumeSchema>;

/** `GET /v1/me/resume`: having no resume yet is a normal state, not an error. */
export const resumeStateSchema = z.object({ resume: resumeSchema.nullable() });
export type ResumeState = z.infer<typeof resumeStateSchema>;
