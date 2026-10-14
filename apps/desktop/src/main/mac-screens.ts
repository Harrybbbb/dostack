import { execFile } from "node:child_process";
import { z } from "zod";
import { type MacScreens } from "./notch-geometry";

/**
 * Asks macOS (AppKit, through JavaScript for Automation) where each screen's notch is: the gap between
 * `auxiliaryTopLeftArea` and `auxiliaryTopRightArea`. Reading screen geometry needs no permission.
 */
const SCRIPT = `
ObjC.import("AppKit");
var list = $.NSScreen.screens, out = [];
for (var i = 0; i < list.count; i++) {
  var s = list.objectAtIndex(i), f = s.frame, l = s.auxiliaryTopLeftArea, r = s.auxiliaryTopRightArea;
  var notch = l && r && l.size.width > 0 && r.size.width > 0
    ? { left: l.origin.x + l.size.width, right: r.origin.x, height: l.size.height }
    : null;
  out.push({ frame: { x: f.origin.x, y: f.origin.y, width: f.size.width, height: f.size.height }, notch: notch });
}
JSON.stringify(out);
`;

const rect = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() });
const screensSchema = z
  .array(
    z.object({
      frame: rect,
      notch: z.object({ left: z.number(), right: z.number(), height: z.number() }).nullable(),
    }),
  )
  .min(1);

export function probeMacScreens(timeoutMs = 3_000): Promise<MacScreens | null> {
  if (process.platform !== "darwin") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", SCRIPT],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          const screens = screensSchema.parse(JSON.parse(stdout));
          resolve({ primaryHeight: screens[0]!.frame.height, screens });
        } catch {
          resolve(null);
        }
      },
    );
  });
}
