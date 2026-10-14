import { z } from "zod";

export * from "./desktop-bridge";

/** Where a page may send people inside the app: an absolute path on the app's own origin. */
export const appPathSchema = z
  .string()
  .min(1)
  .max(2_048)
  .refine((path) => path.startsWith("/") && !path.startsWith("//") && !path.includes("\\"), "Must be an app path");

export const appearanceSchema = z.enum(["system", "light", "dark"]);
export type Appearance = z.infer<typeof appearanceSchema>;

export const notchGeometrySchema = z.object({
  /** The display's hardware notch in CSS pixels (points), or null on a display without one. */
  notch: z.object({ width: z.number().positive().max(800), height: z.number().positive().max(120) }).nullable(),
  /** The menu bar's height on that display; a notch-less display draws a notch this tall. */
  menuBarHeight: z.number().min(0).max(120),
});
export type NotchGeometry = z.infer<typeof notchGeometrySchema>;

export const notchPresentationSchema = z.object({ visible: z.boolean() });

export const microphoneAccessSchema = z.enum(["granted", "denied", "restricted", "not-determined", "unknown"]);
export type MicrophoneAccess = z.infer<typeof microphoneAccessSchema>;
