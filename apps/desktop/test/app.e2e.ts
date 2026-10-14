/**
 * DoStack for Mac, end to end: the real app (Electron) against the running web app, API, worker and speech
 * service. A synthesized voice stands in for the microphone. Needs `pnpm dev` (or DOSTACK_APP_URL) and the
 * development account from .env (DEV_TEST_EMAIL / DEV_TEST_PASSWORD).
 *
 *   pnpm --filter @agentos/desktop test:e2e
 *
 * Screenshots land in apps/desktop/test-results/.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Page, waitFor } from "./cdp";

const ROOT = resolve(__dirname, "..");
const SERVER = process.env.DOSTACK_APP_URL ?? "http://localhost:3000";
const ARTIFACTS = join(ROOT, "test-results");
const PORT = 9400 + Math.floor(Math.random() * 400);
/**
 * What the person says, and how long they pause after each part. The second part comes well after the run
 * for the first has finished: in the notch it continues that run instead of starting another (ADR 0017).
 */
const SPOKEN: [text: string, pauseSeconds: number][] = [
  ["What is the capital of France?", 18],
  ["And what about Japan?", 30],
];

function devAccount(): { email: string; password: string } {
  const file = resolve(ROOT, "../../.env");
  const env = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  const email = process.env.DEV_TEST_EMAIL ?? env.DEV_TEST_EMAIL;
  const password = process.env.DEV_TEST_PASSWORD ?? env.DEV_TEST_PASSWORD;
  if (!email || !password) throw new Error("Set DEV_TEST_EMAIL and DEV_TEST_PASSWORD (in .env) for end-to-end tests.");
  return { email, password };
}

const RATE = 16_000;

/** One phrase as 16 kHz mono 16-bit PCM. */
function synthesizePhrase(text: string, dir: string): Buffer {
  const aiff = join(dir, "phrase.aiff");
  const raw = join(dir, "phrase.wav");
  execFileSync("say", ["-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", aiff, raw]);
  const source = readFileSync(raw);
  let offset = 12;
  while (offset + 8 <= source.length) {
    const id = source.toString("ascii", offset, offset + 4);
    const size = source.readUInt32LE(offset + 4);
    if (id === "data") return Buffer.from(source.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  throw new Error("No audio in the synthesized speech");
}

/** The whole recording as a WAV file, with silence first so listening has started before it plays. */
function synthesizeSpeech(parts: [string, number][], dir: string): string {
  const silence = (seconds: number) => Buffer.alloc(RATE * 2 * seconds);
  const data = Buffer.concat([
    silence(2),
    ...parts.flatMap(([text, pause]) => [synthesizePhrase(text, dir), silence(pause)]),
  ]);
  const rate = RATE;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  const file = join(dir, "speech.wav");
  writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

interface NotchState {
  shape: string;
  mic: string;
  status: string;
  label: string;
}

const NOTCH_STATE = `(() => {
  const el = document.querySelector("[data-notch-shape]");
  return el && { shape: el.dataset.notchShape, mic: el.dataset.mic, status: el.dataset.status, label: el.getAttribute("aria-label") ?? "" };
})()`;

describe("DoStack for Mac", () => {
  let app: ChildProcess;
  let profile: string;
  /** Stands in for the shortcut: what's written here, the stand-in helper reports as `down` / `up`. */
  let keys: string;
  let main: Page;
  let notch: Page;

  beforeAll(async () => {
    mkdirSync(ARTIFACTS, { recursive: true });
    profile = mkdtempSync(join(tmpdir(), "dostack-e2e-"));
    const voice = synthesizeSpeech(SPOKEN, profile);
    keys = join(profile, "keys");
    execFileSync("mkfifo", [keys]);
    const helper = join(profile, "hotkey-helper");
    writeFileSync(helper, `#!/bin/sh\necho ready\nwhile true; do read -r line < "${keys}" && echo "$line"; done\n`);
    chmodSync(helper, 0o755);
    const electron = createRequire(join(ROOT, "package.json"))("electron") as unknown as string;
    app = spawn(electron, [`--remote-debugging-port=${PORT}`, ROOT], {
      env: {
        ...process.env,
        DOSTACK_USER_DATA: join(profile, "user-data"),
        DOSTACK_APP_URL: SERVER,
        DOSTACK_FAKE_MIC: `${voice}%noloop`,
        DOSTACK_HOTKEY_HELPER: helper,
      },
      stdio: "ignore",
    });
    main = await Page.open(PORT, (target) => !target.url.includes("/notch") && target.url.startsWith(SERVER));
    notch = await Page.open(PORT, (target) => target.url === `${SERVER}/notch`);
  });

  afterAll(async () => {
    main?.close();
    notch?.close();
    if (app && app.exitCode === null) {
      const exited = new Promise((resolve) => app.once("exit", resolve));
      app.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  });

  it("opens DoStack in a Mac window, with room for the window controls", async () => {
    // Wait for React to own the form (hydrated), or the browser would submit it natively.
    await waitFor("the sign-in form", () =>
      main.evaluate<boolean>(
        `location.pathname === "/sign-in" && Object.keys(document.querySelector('button[type="submit"]') ?? {}).some((key) => key.startsWith("__reactProps"))`,
      ),
    );
    expect(await main.evaluate("document.documentElement.dataset.desktop")).toBe("mac");
    expect(await main.evaluate("typeof window.dostackDesktop")).toBe("object");
    expect(await main.evaluate("navigator.userAgent")).toMatch(/DoStackDesktop\/\d/);
    expect(await main.evaluate("navigator.userAgent")).not.toMatch(/Electron/);
    // The notch page has the bridge too; Node never reaches either page.
    expect(await notch.evaluate("typeof window.dostackDesktop")).toBe("object");
    expect(await notch.evaluate("typeof require + typeof process")).toBe("undefinedundefined");

    const { email, password } = devAccount();
    await main.evaluate(`(() => {
      const set = (name, value) => {
        const input = document.querySelector('input[name="' + name + '"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      set("email", ${JSON.stringify(email)});
      set("password", ${JSON.stringify(password)});
      document.querySelector('button[type="submit"]').click();
    })()`);
    await waitFor(
      "the overview",
      () => main.evaluate<boolean>(`location.pathname === "/" && !!document.querySelector("aside")`),
      30_000,
    );
    await new Promise((r) => setTimeout(r, 1_500));

    expect(await main.evaluate(`getComputedStyle(document.querySelector("aside")).paddingTop`)).toBe("40px");
    const region = await main.evaluate<string>(
      `(() => { const s = getComputedStyle(document.querySelector("header")); return s.getPropertyValue("app-region") || s.getPropertyValue("-webkit-app-region"); })()`,
    );
    expect(region).toBe("drag");
    // The new profile follows the system appearance; capture both.
    for (const scheme of ["light", "dark"]) {
      await main.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      await new Promise((r) => setTimeout(r, 800));
      expect(await main.evaluate(`document.documentElement.classList.contains("${scheme}")`)).toBe(true);
      writeFileSync(join(ARTIFACTS, `main-${scheme}.png`), await main.screenshot());
    }
    await main.send("Emulation.setEmulatedMedia", { features: [] });
  });

  it("holds the shortcut to talk, sends only speech, and keeps one run across holds", async () => {
    // The notch window is see-through; a desktop-like color behind it makes its shape visible in screenshots.
    await notch.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 112, g: 128, b: 150, a: 1 } });
    // Count the audio the notch sends to the speech service (binary WebSocket frames, 100 ms each).
    let audioFrames = 0;
    notch.on("Network.webSocketFrameSent", (params: { response: { opcode: number } }) => {
      if (params.response.opcode === 2) audioFrames += 1;
    });
    await notch.send("Network.enable");

    const latestRuns = () =>
      main.evaluate<{ id: string; objective: string }[]>(`(async () => {
        const ws = (await (await fetch("/v1/workspaces?limit=100")).json()).items;
        const id = localStorage.getItem("agentos.currentWorkspaceId") ?? ws[0].id;
        return (await (await fetch("/v1/workspaces/" + id + "/runs?limit=5")).json()).items;
      })()`);
    const before = (await latestRuns())[0]?.id ?? null;
    const notchState = () => notch.evaluate<NotchState | null>(NOTCH_STATE);
    const key = (word: "down" | "up") => writeFileSync(keys, `${word}\n`);
    /** Holds the shortcut until `heard` shows in the notch (plus the pause that ends it), then lets go. */
    const holdWhileSaying = async (heard: string) => {
      key("down");
      await waitFor("the notch to listen", async () => (await notchState())?.mic === "listening");
      await waitFor(
        `“${heard}” to be heard`,
        async () => (await notchState())?.label.toLowerCase().includes(heard),
        30_000,
      );
      await new Promise((r) => setTimeout(r, 1_500));
      key("up");
    };

    // Held: the microphone is on only while the shortcut is down.
    const startedAt = Date.now();
    key("down");
    const listening = await waitFor("the notch to listen", async () => {
      const state = await notchState();
      return state?.mic === "listening" ? state : null;
    });
    expect(listening.label).toContain("Say an agent’s name");
    await new Promise((r) => setTimeout(r, 400));
    writeFileSync(join(ARTIFACTS, "notch-listening.png"), await notch.screenshot());
    await waitFor(
      "“france” to be heard",
      async () => (await notchState())?.label.toLowerCase().includes("france"),
      30_000,
    );
    await new Promise((r) => setTimeout(r, 1_500));
    key("up");
    const heldFor = (Date.now() - startedAt) / 1_000;
    const first = await waitFor(
      "the first answer",
      async () => {
        const state = await notchState();
        return state && ["Done", "Couldn’t finish", "Stopped"].includes(state.status) ? state : null;
      },
      120_000,
      500,
    );
    writeFileSync(join(ARTIFACTS, "notch-finished.png"), await notch.screenshot());
    expect(first.status).toBe("Done");
    expect(first.label.toLowerCase()).toContain("paris");
    expect(first.mic).toBe("off"); // let go: not listening any more
    // Only speech (and a little around it) went out, not the silence the microphone also heard.
    expect(audioFrames).toBeGreaterThan(10);
    expect(audioFrames).toBeLessThan(heldFor * 10 * 0.75);
    const run = (await latestRuns())[0]!;
    expect(run.id).not.toBe(before);
    expect(run.objective.toLowerCase()).toContain("capital of france");

    // Held again while the answer still shows: the same run continues.
    await holdWhileSaying("japan");
    const second = await waitFor(
      "the follow-up answer in the same run",
      async () => {
        const state = await notchState();
        return state?.status === "Done" && state.label.toLowerCase().includes("tokyo") ? state : null;
      },
      120_000,
      500,
    );
    writeFileSync(join(ARTIFACTS, "notch-continued.png"), await notch.screenshot());
    expect(second.mic).toBe("off");
    const runs = await latestRuns();
    expect(runs[0]!.id).toBe(run.id);
    expect(runs[1]?.id ?? null).toBe(before);

    // "Open" shows the run in DoStack's window, and the notch steps aside.
    await notch.evaluate(
      `[...document.querySelectorAll("[data-notch-root] button")].find((b) => b.textContent === "Open").click()`,
    );
    await waitFor("the run page", () => main.evaluate<boolean>(`location.pathname === "/runs/${run.id}"`));
    await new Promise((r) => setTimeout(r, 1_500));
    writeFileSync(join(ARTIFACTS, "run-continued.png"), await main.screenshot());
    await waitFor(
      "the notch to fold away",
      async () => (await notch.evaluate<NotchState | null>(NOTCH_STATE))?.shape === "hidden",
    );
  });
});
