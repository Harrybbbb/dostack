import { describe, expect, it } from "vitest";
import { desktopCapability, desktopCapabilityFor } from "./desktop/desktop.capability";
import { type RemoteOptions, runnerAware } from "./remote";
import { type CapabilityDefinition, resolveCapability, type ToolContext } from "./types";

/** A workspace whose online runner (if any) reports `platform`. */
function options(runner: { platform: string | null } | null): RemoteOptions {
  return {
    prisma: {
      runner: { findFirst: async () => (runner ? { id: "r1", name: "PC", ...runner } : null) },
      runnerAction: {},
    } as unknown as RemoteOptions["prisma"],
    allowLocal: true,
    actionTimeoutMs: 1_000,
  };
}
const desktop = (runner: { platform: string | null } | null) =>
  runnerAware(desktopCapability as CapabilityDefinition & { id: "DESKTOP" }, options(runner));
const names = (capability: CapabilityDefinition) => capability.tools.map((t) => t.name).sort();

describe("runnerAware with desktop platforms (ADR 0015)", () => {
  it("gives a Windows runner the Windows tools and instructions", async () => {
    const resolved = await resolveCapability(desktop({ platform: "windows" }), { workspaceId: "w" });
    expect(names(resolved)).toEqual(names(desktopCapabilityFor("windows")));
    expect(resolved.instructions).toBe(desktopCapabilityFor("windows").instructions);
  });

  it("gives a Mac runner the Mac tools", async () => {
    const resolved = await resolveCapability(desktop({ platform: "darwin" }), { workspaceId: "w" });
    expect(names(resolved)).toEqual(names(desktopCapabilityFor("mac")));
  });

  it("uses the worker's own desktop without a runner", async () => {
    const resolved = await resolveCapability(desktop(null), { workspaceId: "w" });
    expect(names(resolved)).toEqual(names(desktopCapability));
  });

  it("never runs another platform's action on the worker when the runner has gone", async () => {
    const other = process.platform === "win32" ? "darwin" : "windows";
    const resolved = await resolveCapability(desktop({ platform: other }), { workspaceId: "w" });
    const tool = resolved.tools.find((t) => t.name === "list_running_apps")!;
    // The runner went offline between choosing the tools and running one (no workspace finds no runner).
    const context = { workspaceId: "", signal: new AbortController().signal } as unknown as ToolContext;
    await expect(tool.execute(undefined as never, context)).rejects.toThrow(/No runner is online for desktop work/);
  });
});
