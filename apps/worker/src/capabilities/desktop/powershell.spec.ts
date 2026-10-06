import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => ({
  calls: [] as { command: string; args: string[]; options: { env: NodeJS.ProcessEnv } }[],
  result: { code: 0, stdout: "", stderr: "" },
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      spawned.calls.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: () => true,
      });
      setImmediate(() => {
        child.stdout.end(spawned.result.stdout);
        child.stderr.end(spawned.result.stderr);
        child.emit("close", spawned.result.code);
      });
      return child;
    },
  };
});

import { compactScript, explainPowerShell, runPowerShellScript, runWindowsAction, windowsLibrary } from "./powershell";

const signal = new AbortController().signal;
const script = (args: string[]) =>
  Buffer.from(args[args.indexOf("-EncodedCommand") + 1]!, "base64").toString("utf16le");

afterEach(() => {
  spawned.calls = [];
  spawned.result = { code: 0, stdout: "", stderr: "" };
  delete process.env.OPENAI_API_KEY;
});

describe("Windows PowerShell (ADR 0015)", () => {
  it("runs the same script file as the local runner", () => {
    const worker = readFileSync(join(__dirname, "windows.ps1"));
    const runner = readFileSync(join(__dirname, "../../../../../cli/src/agentos_cli/runner/windows.ps1"));
    expect(runner.equals(worker)).toBe(true);
  });

  it("fits the script on a Windows command line (32,767 characters)", () => {
    expect(Buffer.from(windowsLibrary(), "utf16le").toString("base64").length).toBeLessThan(30_000);
    expect(compactScript("# note\n\n  # indented\n$a = 1\r\n  $b = '#x'")).toBe("$a = 1\n  $b = '#x'");
  });

  it("passes values as environment variables, never in the script, and keeps DoStack's secrets out", async () => {
    process.env.OPENAI_API_KEY = "sk-secret";
    spawned.result.stdout = "Sticky Notes\r\n";
    const hostile = "Notes'; Remove-Item -Recurse C:\\ #";
    await expect(runWindowsAction("open_app", [hostile], signal)).resolves.toBe("Sticky Notes");
    const [call] = spawned.calls;
    expect(call!.command).toBe("powershell.exe");
    expect(call!.args).toContain("-NonInteractive");
    expect(script(call!.args)).not.toContain("Remove-Item");
    expect(call!.options.env.DOSTACK_ACTION).toBe("open_app");
    expect(call!.options.env.DOSTACK_ARG_1).toBe(hostile);
    expect(call!.options.env.OPENAI_API_KEY).toBeUndefined();
  });

  it("wraps approved scripts so failures come back in plain words", async () => {
    spawned.result = { code: 1, stdout: "", stderr: "DOSTACK: The script failed: Access is denied.\r\n" };
    await expect(runPowerShellScript("Get-Date", signal)).rejects.toThrow(/^The script failed: Access is denied\.$/);
    expect(script(spawned.calls[0]!.args)).toContain("try {\nGet-Date\n}");
  });

  it("explains failures without PowerShell's serialization noise", () => {
    expect(explainPowerShell("DOSTACK: Safari is a Mac app, so it isn't available on this Windows PC.")).toBe(
      "Safari is a Mac app, so it isn't available on this Windows PC.",
    );
    expect(explainPowerShell('#< CLIXML\r\n<Objs Version="1.1">\r\nSomething broke\r\n')).toBe(
      "The Windows action failed: Something broke",
    );
  });
});
