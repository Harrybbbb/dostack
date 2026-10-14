import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSettings, SettingsStore } from "./settings";

describe("parseSettings", () => {
  it("keeps what makes sense and drops the rest", () => {
    expect(
      parseSettings({
        serverUrl: "dostack.example.com/x",
        window: { x: 10, y: 20, width: 1200, height: 800 },
        extra: true,
      }),
    ).toEqual({
      serverUrl: "https://dostack.example.com",
      window: { x: 10, y: 20, width: 1200, height: 800, maximized: false },
    });
    expect(parseSettings({ serverUrl: "file:///x", window: { x: 0, y: 0, width: 10, height: 10 } })).toEqual({});
    expect(parseSettings(null)).toEqual({});
    expect(parseSettings("nope")).toEqual({});
  });
});

describe("SettingsStore", () => {
  it("survives a damaged file and writes privately", () => {
    const dir = mkdtempSync(join(tmpdir(), "dostack-settings-"));
    const file = join(dir, "settings.json");
    writeFileSync(file, "{ not json");
    const store = new SettingsStore(file);
    expect(store.get()).toEqual({});
    store.update({ serverUrl: "http://localhost:3000" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ serverUrl: "http://localhost:3000" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(new SettingsStore(file).get()).toEqual({ serverUrl: "http://localhost:3000" });
  });
});
