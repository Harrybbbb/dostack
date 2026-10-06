import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Frame, type Page } from "playwright-core";
import { ToolError } from "../types";

/**
 * The worker's own browser engine (ADR 0014): Playwright driving Google Chrome, one tab per run.
 *
 * - **attach**: tabs open in the person's own Chrome, the one they use every day (signed in, DoStack open in
 *   another tab). Chrome allows this once they turn on remote debugging at chrome://inspect/#remote-debugging,
 *   and asks them to Allow each connection.
 * - **window**: a separate DoStack Chrome window with its own profile (~/.dostack/browser).
 * - **auto** (default): attach when the person's Chrome allows it, otherwise the separate window.
 *
 * The runner has the same engine in Python (`runner/browser.py`). Both evaluate the shared page script for
 * everything they read or check, so they allow and refuse exactly the same things.
 */

export const BROWSER_OPS = [
  "browser_open",
  "browser_read",
  "browser_click",
  "browser_fill",
  "browser_upload",
  "browser_submit",
  "browser_review",
] as const;
export type BrowserOp = (typeof BROWSER_OPS)[number];

export interface BrowserEngine {
  /** Runs one operation for a run's tab and returns what the agent should read. Throws ToolError. */
  run(op: BrowserOp, args: Record<string, unknown>): Promise<string>;
}

/** The page script as an evaluatable function expression (comments and the trailing semicolon removed). */
export function pageScript(source = readFileSync(join(__dirname, "page-script.js"), "utf8")): string {
  return source
    .split("\n")
    .filter((line) => !line.startsWith("//"))
    .join("\n")
    .trim()
    .replace(/;$/, "");
}

/** Snapshot of one frame, as the page script returns it. */
export interface FrameSnapshot {
  url: string;
  title: string;
  top: boolean;
  blocked: boolean;
  text: string;
  lines: string[];
  signs: string[];
  /** An anti-bot check that may ask the person for a puzzle when the form is submitted. */
  guarded?: boolean;
}

export type BrowserMode = "auto" | "attach" | "window";

interface Inspection {
  found: boolean;
  kind?: string;
  label?: string;
  question?: string;
  options?: string[] | null;
  value?: string;
  matches?: boolean;
  sensitive?: boolean;
  final?: boolean;
  blocked?: boolean;
  host?: string;
}

const OUTPUT_BUDGET = 7_800;
const FIELDS_BUDGET = 5_500;
export const BLOCKED_NOTE =
  "Note: DoStack doesn't click, fill or submit anything on this site (its terms forbid automation). Read what you need, then find the company's own application page.";

/** What the agent reads about a page. The same layout as the runner's `format_snapshot`. */
export function formatSnapshot(frames: FrameSnapshot[], lead = ""): string {
  const top = frames.find((f) => f.top) ?? frames[0];
  if (!top) return `${lead}The page is empty.`.trim();
  const signs = [...new Set(frames.flatMap((f) => f.signs))];
  const parts: string[] = [];
  if (lead) parts.push(lead);
  parts.push(`Page: ${top.title || "(untitled)"}`, `Address: ${top.url}`);
  for (const note of signNotes(
    signs,
    frames.some((f) => f.guarded),
  ))
    parts.push(note);
  if (top.blocked) parts.push(BLOCKED_NOTE);
  let fields = "";
  for (const line of frames.flatMap((f) => f.lines)) {
    if (fields.length + line.length > FIELDS_BUDGET) {
      fields += "… more fields below; scroll is not needed, they exist on the page\n";
      break;
    }
    fields += `${line}\n`;
  }
  parts.push(fields ? `Fields and buttons:\n${fields.trimEnd()}` : "Fields and buttons: none");
  const used = parts.join("\n").length;
  const room = OUTPUT_BUDGET - used - 10;
  if (top.text && room > 200) parts.push(`Text:\n${top.text.slice(0, room)}`);
  return parts.join("\n");
}

/** What each sign means for the agent. The same wording as the runner's `sign_notes`. */
export function signNotes(signs: string[], guarded: boolean): string[] {
  const notes: string[] = [];
  if (signs.includes("needs sign-in")) {
    notes.push(
      "Note: this page asks to sign in. Never type passwords or create accounts: ask the person to sign in in the browser, then to tell you to continue.",
    );
  }
  if (signs.includes("human check (CAPTCHA)")) {
    notes.push(
      "Note: a human check (CAPTCHA) is on screen. Don't try to solve it and don't stop: fill the form as usual; submit_form waits for the person to solve it.",
    );
  } else if (guarded) {
    notes.push(
      "Note: this form has an invisible anti-bot check. Fill it as usual; if a puzzle appears when it's submitted, submit_form waits for the person to solve it.",
    );
  }
  return notes;
}

const errorMessage = (error: unknown) => (error instanceof ToolError ? error.message : null);

/** A label as the agent and people read it: without required marks ("Full name ✱" → "Full name"). */
export const plainLabel = (label: string | undefined) =>
  (label ?? "")
    .replace(/✱/g, " ")
    .replace(/\s\*+(?=\s|$)|\*+$/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Where the person's everyday Chrome keeps its profile (and, with remote debugging on, DevToolsActivePort). */
export function chromeDataDir(): string {
  if (process.platform === "darwin") return join(homedir(), "Library/Application Support/Google/Chrome");
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/User Data");
  return join(homedir(), ".config/google-chrome");
}

/**
 * The person's running Chrome, if it lets tools connect: Chrome writes the port and path to DevToolsActivePort
 * while remote debugging is on (chrome://inspect/#remote-debugging). Null when it's off or Chrome isn't running.
 */
export async function attachableChrome(dataDir = chromeDataDir()): Promise<string | null> {
  let lines: string[];
  try {
    lines = readFileSync(join(dataDir, "DevToolsActivePort"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
  const port = Number(lines[0]);
  const path = lines[1];
  if (!Number.isInteger(port) || port <= 0 || port > 65_535 || !path?.startsWith("/devtools/browser/")) return null;
  // The file outlives Chrome: only a port that answers counts.
  const listening = await new Promise<boolean>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port, timeout: 800 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
  return listening ? `ws://127.0.0.1:${port}${path}` : null;
}

export const TURN_ON_ATTACH =
  "To use your own Chrome, open chrome://inspect/#remote-debugging in it and turn on remote debugging, then try again.";

export function chromePath(): string | null {
  const candidates =
    process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : process.platform === "win32"
        ? [
            join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
            join(process.env.PROGRAMFILES ?? "C:/Program Files", "Google/Chrome/Application/chrome.exe"),
          ]
        : ["/opt/google/chrome/chrome", "/usr/bin/google-chrome"];
  return candidates.find((path) => existsSync(path)) ?? null;
}

/** Why this machine can't show a browser window, or null when it can. */
export function localBrowserUnavailable(): string | null {
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return "Browser work needs a computer with a screen.";
  }
  if (!chromePath()) return "Browser work needs Google Chrome installed.";
  return null;
}

export interface EngineOptions {
  mode?: BrowserMode;
  /** The separate window's profile. */
  profileDir?: string;
  /** The person's Chrome profile folder, where DevToolsActivePort appears (attach). */
  chromeDataDir?: string;
  /** Tests only: people always see the window. */
  headless?: boolean;
  /** How long submit_form waits for the person to solve a human check, in seconds. */
  humanWaitSeconds?: number;
}

interface Session {
  context: BrowserContext;
  /** The person's own Chrome: never close it, only the tabs DoStack opened. */
  attached: boolean;
  browser: Browser | null;
}

export class PlaywrightEngine implements BrowserEngine {
  private session: Promise<Session> | null = null;
  private readonly pages = new Map<string, Page>();
  private readonly script: string;
  private readonly mode: BrowserMode;
  private readonly profileDir: string;
  private readonly dataDir: string;
  private readonly headless: boolean;
  private readonly humanWaitMs: number;

  constructor(options: EngineOptions = {}) {
    this.mode = options.mode ?? "auto";
    this.profileDir = options.profileDir ?? join(homedir(), ".dostack", "browser");
    this.dataDir = options.chromeDataDir ?? chromeDataDir();
    this.headless = options.headless ?? false;
    this.humanWaitMs = (options.humanWaitSeconds ?? 150) * 1000;
    this.script = pageScript();
  }

  /** Closes DoStack's tabs (in the person's Chrome) or its own window (tests and shutdown). */
  async close(): Promise<void> {
    const session = await this.session?.catch(() => null);
    const pages = [...this.pages.values()];
    this.session = null;
    this.pages.clear();
    if (!session) return;
    if (session.attached) {
      await Promise.all(pages.map((page) => page.close().catch(() => undefined)));
      return;
    }
    await session.context.close().catch(() => undefined);
  }

  async run(op: BrowserOp, args: Record<string, unknown>): Promise<string> {
    const run = String(args.run ?? "");
    try {
      switch (op) {
        case "browser_open":
          return await this.open(run, String(args.url ?? ""));
        case "browser_read":
          return formatSnapshot(await this.snapshot(await this.page(run)));
        case "browser_review":
          return JSON.stringify(await this.review(await this.page(run)));
        case "browser_click":
          return await this.click(run, String(args.ref ?? ""), String(args.label ?? ""));
        case "browser_fill":
          return await this.fill(
            run,
            fieldsOf(args.fields),
            args.onlySafe === true,
            typeof args.page === "string" ? args.page : null,
          );
        case "browser_upload":
          return await this.upload(run, String(args.ref ?? ""), String(args.label ?? ""), fileOf(args.file));
        case "browser_submit":
          return await this.submit(run, args);
      }
    } catch (error) {
      const message = errorMessage(error);
      if (message) throw error;
      if (error instanceof Error && /Target (page, context or browser )?(has been )?closed/i.test(error.message)) {
        this.pages.delete(run);
        throw new ToolError("The browser tab was closed. Open the page again.");
      }
      if (error instanceof Error && /Timeout/i.test(error.message)) {
        throw new ToolError("The page didn't respond in time. Read the page again and retry.");
      }
      throw new ToolError("The browser couldn't do that on this page.");
    }
  }

  private async browser(): Promise<Session> {
    this.session ??= this.start().catch((error: unknown) => {
      this.session = null;
      throw error;
    });
    return this.session;
  }

  private async start(): Promise<Session> {
    const endpoint = this.mode === "window" ? null : await attachableChrome(this.dataDir);
    if (endpoint) {
      let browser: Browser;
      try {
        // Chrome asks the person to Allow the connection; give them time to click it.
        browser = await chromium.connectOverCDP(endpoint, { timeout: 60_000 });
      } catch {
        throw new ToolError(
          "Your Chrome didn't let DoStack connect. Click “Allow” when Chrome asks, then try again. (Or turn off remote debugging at chrome://inspect/#remote-debugging to use a separate DoStack window.)",
        );
      }
      const context = browser.contexts()[0];
      if (!context) throw new ToolError("Couldn't find a Chrome window to open tabs in. Open a window and try again.");
      browser.on("disconnected", () => {
        this.session = null;
        this.pages.clear();
      });
      return { context, attached: true, browser };
    }
    if (this.mode === "attach") throw new ToolError(TURN_ON_ATTACH);
    const executablePath = chromePath();
    if (!executablePath) throw new ToolError("Browser work needs Google Chrome installed.");
    try {
      const context = await chromium.launchPersistentContext(this.profileDir, {
        executablePath,
        headless: this.headless,
        viewport: null,
        args: ["--no-first-run", "--no-default-browser-check"],
      });
      context.on("close", () => {
        this.session = null;
        this.pages.clear();
      });
      return { context, attached: false, browser: null };
    } catch {
      throw new ToolError(
        "Couldn't open the DoStack browser window. If one is already open (another DoStack process), close it and try again.",
      );
    }
  }

  private async page(run: string): Promise<Page> {
    const page = this.pages.get(run);
    if (!page || page.isClosed()) throw new ToolError("No page is open for this task yet. Open one first.");
    return page;
  }

  private async open(run: string, url: string): Promise<string> {
    if (!/^https?:\/\//i.test(url)) throw new ToolError("Only http and https pages can be opened.");
    const { context, attached } = await this.browser();
    let page = this.pages.get(run);
    if (!page || page.isClosed()) {
      // DoStack's own window starts with an empty tab: use it rather than leave it lying around.
      const taken = new Set(this.pages.values());
      const blank = attached ? undefined : context.pages().find((p) => p.url() === "about:blank" && !taken.has(p));
      page = blank ?? (await context.newPage());
      this.pages.set(run, page);
    }
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await settle(page);
    await page.bringToFront().catch(() => undefined);
    return formatSnapshot(await this.snapshot(page));
  }

  private async snapshot(page: Page): Promise<FrameSnapshot[]> {
    const frames: FrameSnapshot[] = [];
    for (const frame of page.frames()) {
      try {
        const snap = (await call(frame, this.script, { op: "snapshot" })) as FrameSnapshot | null;
        if (snap && (snap.top || snap.lines.length > 0)) frames.push(snap);
      } catch {
        // detached or still loading: skip that frame
      }
    }
    return frames.sort((a, b) => Number(b.top) - Number(a.top));
  }

  /** The frame holding `ref`, and what the page script says about it. */
  /**
   * The frame holding `ref`, and what the page script says about it. When the reference went stale (the page
   * re-rendered, e.g. while a person was deciding an approval), the one field or button with that label stands in.
   */
  private async locate(
    page: Page,
    ref: string,
    label: string,
    kind?: "button",
  ): Promise<{ frame: Frame; info: Inspection; ref: string }> {
    if (!/^[a-z0-9]{1,16}$/.test(ref)) throw new ToolError("Use a field reference from read_page, like e12.");
    for (const frame of page.frames()) {
      try {
        const info = (await call(frame, this.script, { op: "inspect", ref, label })) as Inspection;
        if (info.found) return { frame, info, ref };
      } catch {
        // try the next frame
      }
    }
    const found: { frame: Frame; ref: string }[] = [];
    for (const frame of page.frames()) {
      try {
        const hit = (await call(frame, this.script, { op: "find", label, kind })) as {
          ref: string | null;
          count: number;
        };
        if (hit.ref) found.push({ frame, ref: hit.ref });
      } catch {
        // try the next frame
      }
    }
    if (found.length === 1) {
      const { frame, ref: live } = found[0]!;
      const info = (await call(frame, this.script, { op: "inspect", ref: live, label })) as Inspection;
      if (info.found) return { frame, info, ref: live };
    }
    throw new ToolError(`There's no field ${ref} on the page now. Read the page again for current references.`);
  }

  private checkLabel(info: Inspection, label: string): void {
    if (!info.matches) {
      throw new ToolError(
        `That reference is “${info.label ?? ""}”, not “${label}”. Read the page again and use the exact label shown.`,
      );
    }
    if (info.blocked) throw new ToolError(BLOCKED_NOTE.replace(/^Note: /, ""));
  }

  private async click(run: string, ref: string, label: string): Promise<string> {
    const page = await this.page(run);
    const { frame, info, ref: live } = await this.locate(page, ref, label);
    this.checkLabel(info, label);
    if (info.final) {
      throw new ToolError(
        `“${info.label}” submits or finalizes something. Only submit_form can press it, after the person approves.`,
      );
    }
    if (info.kind === "password" || info.kind === "file") throw new ToolError("That field can't be clicked.");
    const context = page.context();
    const before = new Set(context.pages());
    await frame.locator(`[data-dostack-ref="${live}"]`).click({ timeout: 10_000 });
    const current = await this.follow(run, page, before);
    return formatSnapshot(await this.snapshot(current), `Clicked “${plainLabel(info.label)}”.`);
  }

  /** After a click, a new tab it opened becomes the run's page. */
  private async follow(run: string, page: Page, before: Set<Page>): Promise<Page> {
    await page.waitForTimeout(700);
    const opened = page
      .context()
      .pages()
      .filter((p) => !before.has(p) && !p.isClosed());
    const current = opened.at(-1) ?? page;
    if (current !== page) this.pages.set(run, current);
    await settle(current);
    return current;
  }

  private async fill(
    run: string,
    fields: FillField[],
    onlySafe: boolean,
    approvedPage: string | null,
  ): Promise<string> {
    const page = await this.page(run);
    if (approvedPage !== null) sameSite(page, approvedPage);
    const results: string[] = [];
    let filled = 0;
    for (const field of fields) {
      try {
        results.push(`✓ ${await this.fillOne(page, field, onlySafe)}`);
        filled += 1;
      } catch (error) {
        results.push(`✗ ${field.label}: ${errorMessage(error) ?? "couldn't be filled"}`);
      }
    }
    return `Filled ${filled} of ${fields.length} field${fields.length === 1 ? "" : "s"}.\n${results.join("\n")}`;
  }

  private async fillOne(page: Page, field: FillField, onlySafe: boolean): Promise<string> {
    const { frame, info, ref } = await this.locate(page, field.ref, field.label);
    this.checkLabel(info, field.label);
    if (onlySafe && info.sensitive) {
      throw new ToolError("needs the person's approval (a sensitive question); use fill_with_approval");
    }
    const locator = frame.locator(`[data-dostack-ref="${ref}"]`);
    const value = field.value;
    switch (info.kind) {
      case "text":
        await locator.fill(value, { timeout: 10_000 });
        break;
      case "select": {
        const options = (await call(frame, this.script, { op: "options", ref })) as { index: number; text: string }[];
        const index = bestOption(
          options.map((o) => o.text),
          value,
        );
        if (index < 0)
          throw new ToolError(
            noMatch(
              value,
              options.map((o) => o.text),
            ),
          );
        await locator.selectOption({ index: options[index]!.index }, { timeout: 10_000 });
        break;
      }
      case "radio": {
        const options = (await call(frame, this.script, { op: "options", ref })) as { ref: string; text: string }[];
        const index = bestOption(
          options.map((o) => o.text),
          value,
        );
        if (index < 0)
          throw new ToolError(
            noMatch(
              value,
              options.map((o) => o.text),
            ),
          );
        await frame.locator(`[data-dostack-ref="${options[index]!.ref}"]`).check({ force: true, timeout: 10_000 });
        break;
      }
      case "checkbox":
        await locator.setChecked(/^(checked|yes|true|on|1|x|✓)$/i.test(value.trim()), {
          force: true,
          timeout: 10_000,
        });
        break;
      case "combobox": {
        // Open it and look at what it offers first; type to narrow the list only when that doesn't settle it.
        // Never press Enter: inside a form it could submit it.
        const choices = () =>
          call(frame, this.script, { op: "options", ref }) as Promise<{ ref: string; text: string }[]>;
        const pick = async (wait: number): Promise<true | string[]> => {
          const listed = await waitForChoices(choices, wait);
          const index = bestOption(
            listed.map((o) => o.text),
            value,
          );
          if (index < 0) return listed.map((o) => o.text);
          await frame.locator(`[data-dostack-ref="${listed[index]!.ref}"]`).click({ timeout: 10_000 });
          return true;
        };
        const typeable = await locator.evaluate((el) => el.tagName === "INPUT").catch(() => false);
        await locator.click({ timeout: 10_000 });
        let picked = await pick(typeable ? 600 : 1_500);
        const offered = picked === true ? [] : picked;
        if (picked !== true && typeable) {
          await locator.fill(value, { timeout: 10_000 });
          picked = await pick(2_000);
          // "Indore, India" finds nothing, "Indore" finds "Indore, Madhya Pradesh, India".
          const first = value.split(",")[0]!.trim();
          if (picked !== true && first && first !== value.trim()) {
            await locator.fill(first, { timeout: 10_000 });
            picked = await pick(2_000);
          }
        }
        if (picked !== true) {
          const seen = picked.length ? picked : offered;
          await page.keyboard.press("Escape").catch(() => undefined);
          const kept = (await call(frame, this.script, { op: "inspect", ref, label: field.label })) as Inspection;
          // A plain field with suggestions that keeps what was typed (and listed nothing) is filled.
          if (!(typeable && seen.length === 0 && kept.found && kept.value && sameText(kept.value, value))) {
            if (typeable) await locator.fill("", { timeout: 10_000 }).catch(() => undefined);
            throw new ToolError(
              seen.length
                ? noMatch(value, seen)
                : `no options appeared for “${value}”; try a shorter value (just the city, say), or read_page to see the field`,
            );
          }
        }
        break;
      }
      case "password":
        throw new ToolError("DoStack never types passwords; ask the person to sign in themselves");
      case "file":
        throw new ToolError("that's a file upload; use upload_resume");
      default:
        throw new ToolError("that isn't a field that can be filled");
    }
    const after = (await call(frame, this.script, { op: "inspect", ref, label: field.label })) as Inspection;
    const shown = after.found && after.value !== undefined ? after.value : value;
    return `${plainLabel(info.label)} = ${shown}`;
  }

  private async upload(run: string, ref: string, label: string, file: UploadFile): Promise<string> {
    const page = await this.page(run);
    const { frame, info, ref: live } = await this.locate(page, ref, label);
    this.checkLabel(info, label);
    if (info.kind !== "file") throw new ToolError(`“${info.label}” isn't a file upload.`);
    await frame
      .locator(`[data-dostack-ref="${live}"]`)
      .setInputFiles(
        { name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.data, "base64") },
        { timeout: 10_000 },
      );
    await settle(page);
    return `Attached ${file.name} to “${plainLabel(info.label)}”.`;
  }

  /** The form as it is now (every field and its value), for the person to review before it's sent. */
  private async review(page: Page): Promise<FormReview> {
    const fields: ReviewField[] = [];
    for (const frame of page.frames()) {
      try {
        const found = (await call(frame, this.script, { op: "fields" })) as ReviewField[] | null;
        if (Array.isArray(found)) fields.push(...found);
      } catch {
        // skip frames that can't be read
      }
    }
    return { url: page.url(), title: await page.title().catch(() => ""), fields };
  }

  /** Whether a human check is on screen and unsolved, in any frame of the page. */
  private async humanPending(page: Page): Promise<boolean> {
    for (const frame of page.frames()) {
      try {
        const state = (await call(frame, this.script, { op: "human" })) as { pending?: boolean } | null;
        if (state?.pending) return true;
      } catch {
        // navigating or detached: nothing pending there
      }
    }
    return false;
  }

  /**
   * Waits (until `deadline`) for the person to solve a human check on screen, bringing the tab forward so they
   * see it. True when none is pending (solved, or there never was one).
   */
  private async waitForPerson(page: Page, deadline: number): Promise<boolean> {
    if (page.isClosed() || !(await this.humanPending(page))) return true;
    await page.bringToFront().catch(() => undefined);
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      if (page.isClosed() || !(await this.humanPending(page))) return true;
    }
    return false;
  }

  private async submit(run: string, args: Record<string, unknown>): Promise<string> {
    const page = await this.page(run);
    const ref = String(args.ref ?? "");
    const label = String(args.label ?? "");
    const approvedPage = String(args.page ?? "");
    const answers = answersOf(args.answers);
    const { frame, info, ref: live } = await this.locate(page, ref, label, "button");
    this.checkLabel(info, label);
    if (info.kind !== "button") throw new ToolError(`“${info.label}” isn't a button.`);
    sameSite(page, approvedPage);
    // The person approved these exact answers: every one still on the page must still hold them.
    const verdicts = await this.compare(page, answers);
    const changed = [...verdicts.entries()].filter(([, v]) => v.status === "different");
    if (changed.length > 0) {
      throw new ToolError(
        `Nothing was submitted: the form no longer matches what the person approved (${changed
          .map(([name, v]) => `“${name}” now says “${v.actual ?? ""}”`)
          .join("; ")}). Fix it or ask again.`,
      );
    }
    // A human check already on screen (a ticked box, a puzzle) must be solved before the form can go.
    const deadline = Date.now() + this.humanWaitMs;
    if (!(await this.waitForPerson(page, deadline))) {
      throw new ToolError(
        `Nothing was sent yet: a human check (CAPTCHA) on the form is waiting for the person. Ask them to solve it in the browser and press “${plainLabel(info.label)}” themselves; everything else is filled in and approved.`,
      );
    }
    const before = new Set(page.context().pages());
    const beforeUrl = page.url();
    const beforeText = (await this.snapshot(page)).find((f) => f.top)?.text ?? "";
    await frame.locator(`[data-dostack-ref="${live}"]`).click({ timeout: 15_000 });
    await page.waitForTimeout(1_500);
    // Invisible checks (Lever, Greenhouse) may show a puzzle only now; the form goes once it's solved.
    const solved = await this.waitForPerson(page, deadline);
    const current = await this.follow(run, page, before);
    const button = plainLabel(info.label);
    if (!solved) {
      return `Pressed “${button}”, and a human check (CAPTCHA) appeared. The form is sent as soon as the person solves it in the browser; don't press it again. Tell them to solve it.`;
    }
    const after = await this.snapshot(current);
    const top = after.find((f) => f.top);
    const stillThere = after.some((f) => f.lines.some((l) => l.includes(`"${button}"`) && l.includes("submits")));
    // Answers that were on the form and are gone now: forms usually clear themselves once they've sent.
    const typed = answers.filter((a) => a.value.trim());
    const verdictsAfter = stillThere ? await this.compare(current, typed) : new Map();
    const emptied = [...verdictsAfter.values()].filter((v) => v.status === "different" && !v.actual?.trim()).length;
    const outcome = submitOutcome({
      confirmed: CONFIRMATION.test(top?.text ?? "") && !CONFIRMATION.test(beforeText),
      moved: current !== page || current.url() !== beforeUrl,
      stillThere,
      cleared: typed.length > 0 && emptied >= Math.ceil(typed.length / 2),
    });
    const empty = outcome.startsWith("Not sent") ? missingRequired(after) : [];
    return [
      `Pressed “${button}”.`,
      outcome,
      empty.length ? `Required fields still empty: ${empty.join("; ")}.` : "",
      `The page now shows: ${top ? `${top.title} (${top.url})\n${top.text.slice(0, 1_500)}` : "(nothing readable)"}`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** For each answer: does a field with that label on the page hold it now (in any frame)? */
  private async compare(
    page: Page,
    answers: { label: string; value: string }[],
  ): Promise<Map<string, { status: string; actual?: string }>> {
    const verdicts = new Map<string, { status: string; actual?: string }>();
    for (const f of page.frames()) {
      try {
        const checked = (await call(f, this.script, { op: "check", answers })) as {
          label: string;
          status: string;
          actual?: string;
        }[];
        for (const item of checked) {
          const known = verdicts.get(item.label);
          if (!known || item.status === "ok" || (item.status === "different" && known.status === "missing")) {
            verdicts.set(item.label, item);
          }
        }
      } catch {
        // skip frames that can't be read
      }
    }
    return verdicts;
  }
}

/** Words a page shows once it has received an application. */
export const CONFIRMATION =
  /thank you|thanks for (applying|your application|your interest)|application (has been |was )?(submitted|received|sent)|we('ve| have) received|successfully (submitted|applied|sent)|submission (received|successful)|we('ll| will) be in touch/i;

/**
 * Whether pressing the final button sent the form, as the agent reads it. The first word decides: "Sent" or
 * "Probably sent" is done (recorded, never sent again), "Not sent" needs fixing. The same wording as the
 * runner's `submit_outcome`.
 */
export function submitOutcome(seen: {
  confirmed: boolean;
  moved: boolean;
  stillThere: boolean;
  cleared: boolean;
}): string {
  if (seen.confirmed) return "Sent: the page confirmed it. This application is done: don't fill or submit it again.";
  if (seen.moved || !seen.stillThere) {
    return "Sent: the form went away after pressing. This application is done: don't fill or submit it again.";
  }
  if (seen.cleared) {
    return "Probably sent: the form emptied itself after pressing, which forms do once they've received it. This application is done: don't fill or submit it again.";
  }
  return "Not sent: the form is still showing with its answers, so it probably flagged something. Read the page for errors, fix them, then submit_form again.";
}

/** One form field as the person reviews it. */
export interface ReviewField {
  label: string;
  question: string;
  kind: string;
  value: string;
  required: boolean;
  sensitive: boolean;
}

export interface FormReview {
  url: string;
  title: string;
  fields: ReviewField[];
}

/**
 * The option to pick for a value, the same choice as the runner's `best_option`. In order: the exact one; the
 * only one starting with the value as whole words ("Yes" → "Yes, I am authorized"); the only one the value starts
 * with ("Yes, I am" → "Yes"); for a number ("5 years"), the only range holding it ("5-7 years", "5+"); the only
 * one containing the value; the only one containing every comma-separated part ("Indore, India" → "Indore,
 * Madhya Pradesh, India"); the only one starting with the first part; for declining, the only decline option.
 * -1 when none fits or it's ambiguous ("Remote" among "Remote - India" and "Remote - US"): guessing could pick
 * the wrong one.
 */
export function bestOption(options: string[], value: string): number {
  const n = (text: string) =>
    text
      .toLowerCase()
      .replace(/[‘’]/g, "'")
      .replace(/[^\p{L}\p{N}_+#'.,\-–<>\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const want = n(value).replace(/[.,\s]+$/, "");
  if (!want) return -1;
  const parts = want
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const texts = options.map(n);
  const exact = texts.findIndex((t) => t.replace(/[.,\s]+$/, "") === want);
  if (exact >= 0) return exact;
  const words = (t: string, prefix: string) =>
    t.startsWith(prefix) && (t.length === prefix.length || /[^\p{L}\p{N}_]/u.test(t[prefix.length]!));
  const number = want.match(/^(\d+(?:\.\d+)?)\s*\+?\s*(?:years?|yrs?)?$/)?.[1];
  const tests: ((t: string) => boolean)[] = [
    (t) => words(t, want),
    (t) => t.length >= 2 && words(want, t),
    ...(number === undefined ? [] : [(t: string) => inRange(t, Number(number))]),
    (t) => t.includes(want),
    (t) => parts.length > 1 && parts.every((part) => t.includes(part)),
    (t) => Boolean(parts[0]) && t.startsWith(parts[0]!),
  ];
  if (DECLINE.test(want)) tests.push((t) => DECLINE.test(t));
  for (const test of tests) {
    const hits = texts.flatMap((t, i) => (test(t) ? [i] : []));
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) return -1;
  }
  return -1;
}

/** Declining to answer, however a form words it. */
const DECLINE =
  /decline|prefer not|rather not|don'?t wish|do not wish|choose not|not (?:to )?(?:say|answer|disclose|specify)|no answer/;

/** Whether an option written as a range ("3-5 years", "5+", "10 or more", "less than 1 year") holds `x`. */
function inRange(text: string, x: number): boolean {
  const num = "(\\d+(?:\\.\\d+)?)";
  let m = text.match(new RegExp(`${num}\\s*(?:-|–|to)\\s*${num}`));
  if (m) return x >= Number(m[1]) && x <= Number(m[2]);
  m = text.match(new RegExp(`(?:less than|under|fewer than|below|<)\\s*${num}`));
  if (m) return x < Number(m[1]);
  m = text.match(new RegExp(`(?:more than|over|above|>)\\s*${num}`));
  if (m) return x > Number(m[1]);
  m = text.match(new RegExp(`${num}\\s*(?:\\+|or more|and above|and up)`));
  if (m) return x >= Number(m[1]);
  m = text.match(new RegExp(`^${num}\\b`));
  return m !== null && Number(m[1]) === x && !/\d/.test(text.slice(m[0].length));
}

/** What the agent reads when no option fits: all of them, to pick from. */
function noMatch(value: string, options: string[]): string {
  const shown = options.slice(0, 40).map((o) => `“${o}”`);
  return `no option matches “${value}”. It only takes one of: ${shown.join(" | ")}${options.length > 40 ? ` | … ${options.length - 40} more` : ""}. Fill it again with the one that fits best, exactly as written.`;
}

const sameText = (a: string, b: string) =>
  a.toLowerCase().replace(/\s+/g, " ").trim() === b.toLowerCase().replace(/\s+/g, " ").trim();

/** A page-drawn dropdown's options, as soon as they're on screen (lists often load or animate in). */
async function waitForChoices<T>(read: () => Promise<T[]>, ms: number): Promise<T[]> {
  const deadline = Date.now() + ms;
  let last: T[] = [];
  for (;;) {
    last = await read().catch(() => []);
    if (last.length || Date.now() >= deadline) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/** Labels of required fields that are still empty or unticked, from the page read. */
export function missingRequired(frames: FrameSnapshot[]): string[] {
  return frames
    .flatMap((f) => f.lines)
    .filter((l) => l.includes("(required)") && (l.includes("(required) (empty)") || l.endsWith("(required) unchecked")))
    .map((l) => l.match(/^\[[a-z0-9]+\] [a-z ]+? "([^"]*)"/)?.[1] ?? l)
    .slice(0, 10);
}

/** Approved actions only happen on the site the person approved them for. */
function sameSite(page: Page, approved: string): void {
  let host: string;
  try {
    host = new URL(approved).hostname;
  } catch {
    throw new ToolError("The approved page address isn't valid.");
  }
  const current = new URL(page.url()).hostname;
  if (host !== current) throw new ToolError(`The tab is on ${current} now, not ${host}. Nothing was changed.`);
}

/** Runs the page script in a frame. A full call expression: the same in Node and Python, and not subject to the page's CSP. */
async function call(frame: Frame, script: string, request: Record<string, unknown>): Promise<unknown> {
  return frame.evaluate(`(${script})(${JSON.stringify(request)})`);
}

/** How much of a page is there: its interactive elements and text. The same measure as the runner's. */
export const PAGE_SIZE =
  "() => document.querySelectorAll('input, select, textarea, button, a[href], [role=button], [role=combobox]').length * 1000 + (document.body ? document.body.innerText.length : 0)";

/**
 * Waits for a page to be ready to read. Many job boards (Ashby, Lever's new forms) draw the page with
 * JavaScript after it loads: read too early, it looks empty or half-built. So after loading, it waits (up to 8 s)
 * until the page has stopped growing for a moment.
 */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  const deadline = Date.now() + 8_000;
  let last = -1;
  let steady = 0;
  while (Date.now() < deadline && !page.isClosed()) {
    const size = (await page.evaluate(`(${PAGE_SIZE})()`).catch(() => -1)) as number;
    steady = size > 0 && size === last ? steady + 1 : 0;
    if (steady >= 2) return;
    last = size;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

export interface FillField {
  ref: string;
  label: string;
  value: string;
}
export interface UploadFile {
  name: string;
  mimeType: string;
  data: string;
}

function fieldsOf(value: unknown): FillField[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const { ref, label, value: v } = item as Record<string, unknown>;
    return typeof ref === "string" && typeof label === "string" && typeof v === "string"
      ? [{ ref, label, value: v }]
      : [];
  });
}

function answersOf(value: unknown): { label: string; value: string }[] {
  return fieldsOf(
    Array.isArray(value) ? value.map((item) => ({ ref: "x", ...(item as Record<string, unknown>) })) : [],
  ).map(({ label, value: v }) => ({ label, value: v }));
}

function fileOf(value: unknown): UploadFile {
  const file = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof file.name !== "string" || typeof file.data !== "string") throw new ToolError("No resume file to attach.");
  return {
    name: file.name,
    mimeType: typeof file.mimeType === "string" ? file.mimeType : "application/octet-stream",
    data: file.data,
  };
}
