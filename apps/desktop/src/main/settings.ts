import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { normalizeServerUrl } from "./server-url";

const boundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().min(400).max(20_000),
  height: z.number().int().min(300).max(20_000),
  maximized: z.boolean().default(false),
});
export type WindowState = z.infer<typeof boundsSchema>;

/** What the app remembers between launches (userData/settings.json). Never secrets: sessions live in cookies. */
export interface Settings {
  serverUrl?: string;
  window?: WindowState;
}

/** Reads settings leniently: a damaged or hand-edited file loses only the fields that don't make sense. */
export function parseSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const settings: Settings = {};
  if (typeof record.serverUrl === "string") {
    const server = normalizeServerUrl(record.serverUrl);
    if (server.ok) settings.serverUrl = server.origin;
  }
  const window = boundsSchema.safeParse(record.window);
  if (window.success) settings.window = window.data;
  return settings;
}

export class SettingsStore {
  private settings: Settings;

  constructor(private readonly file: string) {
    this.settings = SettingsStore.read(file);
  }

  private static read(file: string): Settings {
    try {
      return parseSettings(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      return {};
    }
  }

  get(): Readonly<Settings> {
    return this.settings;
  }

  update(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch };
    // Write then rename, so a crash mid-write never leaves a half-written file.
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.settings, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}
