import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attachableChrome, chromePath, PlaywrightEngine, TURN_ON_ATTACH } from "../src/capabilities/browser/engine";

/**
 * The real engine against a real Chrome (headless) and a job application page with the usual shapes:
 * labels, a question above its field, a hidden file input, radio and dropdown questions, a consent box, an
 * iframe, and the anti-bot checks job boards use. Runs with AGENTOS_BROWSER_TESTS=1 on a machine with
 * Google Chrome (ADR 0014).
 */
const enabled = process.env.AGENTOS_BROWSER_TESTS === "1" && chromePath() !== null;
const html = readFileSync(join(__dirname, "fixtures/job-application.html"), "utf8");

const refOf = (page: string, pattern: RegExp) => {
  const line = page.split("\n").find((l) => pattern.test(l));
  const ref = line?.match(/^\[([a-z0-9]+)\]/)?.[1];
  if (!ref) throw new Error(`No field matching ${pattern} in:\n${page}`);
  return ref;
};

/** Fills the required fields a person would have approved, so a submit can go through. */
async function fillRequired(engine: PlaywrightEngine, run: string, page: string, url: string): Promise<void> {
  const field = (pattern: RegExp, label: string, value: string) => ({ ref: refOf(page, pattern), label, value });
  await engine.run("browser_fill", {
    run,
    page: url,
    onlySafe: false,
    fields: [
      field(/"First Name"/, "First Name", "Ada"),
      field(/"Last Name"/, "Last Name", "Lovelace"),
      field(/"Email"/, "Email", "ada@example.com"),
      field(/"Are you legally authorized/, "Are you legally authorized to work in the United States?", "Yes"),
      field(/"I agree to the privacy policy"/, "I agree to the privacy policy", "checked"),
    ],
  });
}

describe.skipIf(!enabled)("browser engine (real Chrome)", () => {
  let server: Server;
  let base: string;
  let engine: PlaywrightEngine;
  let profile: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      // Stands in for hCaptcha's puzzle frame: its buttons must never be offered to the agent.
      res.end(
        req.url?.startsWith("/hcaptcha") ? "<p>Select all images with a bus</p><button>Verify Answers</button>" : html,
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/jobs/1`;
    profile = mkdtempSync(join(tmpdir(), "dostack-browser-"));
    engine = new PlaywrightEngine({ mode: "window", profileDir: profile, headless: true, humanWaitSeconds: 12 });
  });

  afterAll(async () => {
    await engine?.close();
    server?.close();
    rmSync(profile, { recursive: true, force: true });
  });

  it("reads, fills, checks and submits an application with the same rules as the runner", async () => {
    const run = { run: "run-1" };
    const url = base;
    const page = await engine.run("browser_open", { ...run, url });
    expect(page).toContain("Page: Software Engineer – Acme");
    expect(page).toMatch(/text field "First Name" \(required\) \(empty\)/); // "*" becomes "(required)"
    expect(page).toMatch(/text field "Phone"/); // the label sits above the field's container
    expect(page).toMatch(/file upload "Attach Resume\/CV" \(empty\)/); // hidden behind its label
    expect(page).toMatch(
      /choice "Are you legally authorized to work in the United States\?" \(required\) \(empty\) options: "Yes" \| "No"/,
    );
    expect(page).toMatch(/dropdown "How did you hear about us\?" \(empty\) options: "Select…" \| "LinkedIn"/);
    expect(page).toMatch(/button "Submit application" — submits or finalizes/);
    expect(page).not.toMatch(/button "Search" — submits/); // a search form is just navigation
    expect(page).toMatch(/link "Apply for this job" → "127\.0\.0\.1:\d+\/jobs\/1#application"/);
    expect(page).toMatch(/text field "Portfolio URL"/); // inside the iframe
    expect(page).not.toContain("CAPTCHA");
    expect(page).toContain("Acme builds rockets");

    const submit = refOf(page, /"Submit application"/);
    await expect(engine.run("browser_click", { ...run, ref: submit, label: "Submit application" })).rejects.toThrow(
      /Only submit_form can press it/,
    );
    const first = refOf(page, /"First Name/);
    await expect(engine.run("browser_click", { ...run, ref: first, label: "Expected salary" })).rejects.toThrow(
      /not “Expected salary”/,
    );

    const salary = refOf(page, /"Expected salary"/);
    const auth = refOf(page, /"Are you legally authorized/);
    const source = refOf(page, /"How did you hear/);
    const consent = refOf(page, /"I agree to the privacy policy"/);
    const portfolio = refOf(page, /"Portfolio URL"/);
    // Resume facts: the sensitive salary question is refused even with a matching label.
    const safe = await engine.run("browser_fill", {
      ...run,
      onlySafe: true,
      fields: [
        { ref: first, label: "First Name", value: "Ada" },
        { ref: portfolio, label: "Portfolio URL", value: "ada.dev" },
        { ref: salary, label: "Expected salary", value: "200k" },
      ],
    });
    expect(safe).toContain("Filled 2 of 3 fields.");
    expect(safe).toContain("✓ First Name = Ada");
    expect(safe).toContain("✓ Portfolio URL = ada.dev");
    expect(safe).toMatch(/✗ Expected salary: needs the person's approval/);

    const approved = await engine.run("browser_fill", {
      ...run,
      page: url,
      onlySafe: false,
      fields: [
        { ref: salary, label: "Expected salary", value: "200k" },
        { ref: auth, label: "Are you legally authorized to work in the United States?", value: "Yes" },
        { ref: source, label: "How did you hear about us?", value: "a friend" },
        { ref: consent, label: "I agree to the privacy policy", value: "checked" },
      ],
    });
    expect(approved).toContain("Filled 4 of 4 fields.");
    expect(approved).toContain("= Yes");
    expect(approved).toContain("= A friend");

    // A suggestion list: "Indore, India" isn't offered as typed; the engine retries with "Indore" and picks
    // the one Indore in India.
    const cityFill = await engine.run("browser_fill", {
      ...run,
      fields: [{ ref: refOf(page, /"Current location"/), label: "Current location", value: "Indore, India" }],
    });
    expect(cityFill).toContain("✓ Current location = Indore, Madhya Pradesh, India");

    // The page re-renders (opened again): old references are gone, but a unique label still finds its field.
    const reopened = await engine.run("browser_open", { ...run, url });
    expect(reopened).toContain("Software Engineer");
    const stale = await engine.run("browser_fill", {
      ...run,
      fields: [{ ref: first, label: "First Name", value: "Ada" }],
    });
    expect(stale).toContain("✓ First Name = Ada");
    await engine.run("browser_fill", {
      ...run,
      fields: [
        { ref: salary, label: "Expected salary", value: "200k" },
        { ref: auth, label: "Are you legally authorized to work in the United States?", value: "Yes" },
        { ref: consent, label: "I agree to the privacy policy", value: "checked" },
        { ref: portfolio, label: "Portfolio URL", value: "ada.dev" },
      ],
    });

    // What the person reviews before it's sent: the form as it is.
    const review = JSON.parse(await engine.run("browser_review", run)) as {
      url: string;
      fields: { label: string; value: string; required: boolean; sensitive: boolean; kind: string }[];
    };
    expect(review.url).toBe(url);
    expect(review.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "First Name", value: "Ada", required: true }),
        expect.objectContaining({ label: "Expected salary", value: "200k", sensitive: true }),
        expect.objectContaining({
          label: "Are you legally authorized to work in the United States?",
          value: "Yes",
          kind: "radio",
        }),
        expect.objectContaining({ label: "Portfolio URL", value: "ada.dev" }),
      ]),
    );

    const resume = refOf(page, /"Attach Resume\/CV"/);
    const attached = await engine.run("browser_upload", {
      ...run,
      ref: resume,
      label: "Attach Resume/CV",
      file: { name: "ada.pdf", mimeType: "application/pdf", data: Buffer.from("%PDF-1.4").toString("base64") },
    });
    expect(attached).toBe("Attached ada.pdf to “Attach Resume/CV”.");
    expect(await engine.run("browser_read", run)).toMatch(/file upload "Attach Resume\/CV" has "ada.pdf"/);

    // The person approved 150k; the form says 200k: nothing is sent.
    await expect(
      engine.run("browser_submit", {
        ...run,
        page: url,
        ref: submit,
        label: "Submit application",
        answers: [{ label: "Expected salary", value: "150k" }],
      }),
    ).rejects.toThrow(/no longer matches what the person approved \(“Expected salary” now says “200k”\)/);
    await expect(
      engine.run("browser_submit", {
        ...run,
        page: "https://elsewhere.example/jobs",
        ref: submit,
        label: "Submit application",
        answers: [],
      }),
    ).rejects.toThrow(/not elsewhere.example/);

    const sent = await engine.run("browser_submit", {
      ...run,
      page: url,
      ref: submit,
      label: "Submit application",
      answers: [
        { label: "First Name", value: "Ada" },
        { label: "Expected salary", value: "200k" },
        { label: "Are you legally authorized to work in the United States?", value: "Yes" },
        { label: "I agree to the privacy policy", value: "checked" },
      ],
    });
    // Chrome refuses the submit while required fields are empty, and the agent hears which.
    expect(sent).toContain("Not sent: the form is still showing with its answers");
    expect(sent).toContain("Required fields still empty: Last Name; Email.");

    await fillRequired(engine, run.run, page, url);
    const done = await engine.run("browser_submit", {
      ...run,
      page: url,
      ref: submit,
      label: "Submit application",
      answers: [{ label: "Email", value: "ada@example.com" }],
    });
    expect(done).toContain("Pressed “Submit application”.");
    expect(done).toContain("Thank you for applying!");
    expect(done).toContain("Sent: the page confirmed it.");
  }, 60_000);

  it("picks from dropdowns drawn by the page by their options, never as free text", async () => {
    const run = { run: "run-dropdowns" };
    const page = await engine.run("browser_open", { ...run, url: `${base}?dropdowns=1` });
    expect(page).toMatch(/search dropdown "Years of experience" \(empty\)/);
    expect(page).toMatch(/search dropdown "Preferred work setup" \(empty\)/); // its "Choose an option" isn't a value
    const exp = refOf(page, /"Years of experience"/);
    const setup = refOf(page, /"Preferred work setup"/);

    // A value that isn't offered: nothing is typed in, and the agent gets every option to choose from.
    const wrong = await engine.run("browser_fill", {
      ...run,
      fields: [{ ref: setup, label: "Preferred work setup", value: "Work from anywhere" }],
    });
    expect(wrong).toContain("✗ Preferred work setup: no option matches “Work from anywhere”");
    expect(wrong).toContain("It only takes one of: “Remote” | “Hybrid” | “On-site”");

    const filled = await engine.run("browser_fill", {
      ...run,
      fields: [
        { ref: exp, label: "Years of experience", value: "4 years" }, // a number goes to the range holding it
        { ref: setup, label: "Preferred work setup", value: "remote" },
      ],
    });
    expect(filled).toContain("Filled 2 of 2 fields.");
    expect(filled).toContain("✓ Years of experience = 3-5 years");
    expect(filled).toContain("✓ Preferred work setup = Remote");
    const after = await engine.run("browser_read", run);
    expect(after).toMatch(/search dropdown "Years of experience" = "3-5 years"/);
    const review = JSON.parse(await engine.run("browser_review", run)) as {
      fields: { label: string; value: string }[];
    };
    expect(review.fields).toContainEqual(expect.objectContaining({ label: "Years of experience", value: "3-5 years" }));
  });

  it("reads a form that empties itself after sending as probably sent", async () => {
    const url = `${base}?reset=1`;
    const page = await engine.run("browser_open", { run: "reset", url });
    await fillRequired(engine, "reset", page, url);
    const done = await engine.run("browser_submit", {
      run: "reset",
      page: url,
      ref: refOf(page, /"Submit application"/),
      label: "Submit application",
      answers: [
        { label: "First Name", value: "Ada" },
        { label: "Last Name", value: "Lovelace" },
        { label: "Email", value: "ada@example.com" },
      ],
    });
    expect(done).toContain("Probably sent: the form emptied itself after pressing");
    expect(done).not.toContain("Required fields still empty");
  }, 60_000);

  it("never stops for an invisible anti-bot check, and hides CAPTCHA frames from the agent", async () => {
    const url = `${base}?captcha=invisible`;
    const page = await engine.run("browser_open", { run: "invisible", url });
    expect(page).toContain("Note: this form has an invisible anti-bot check. Fill it as usual");
    expect(page).not.toContain("human check (CAPTCHA) is on screen");
    expect(page).not.toContain("Verify Answers");
    await fillRequired(engine, "invisible", page, url);
    const done = await engine.run("browser_submit", {
      run: "invisible",
      page: url,
      ref: refOf(page, /"Submit application"/),
      label: "Submit application",
      answers: [],
    });
    expect(done).toContain("Thank you for applying!");
  }, 60_000);

  it("waits for the person to solve a check on screen before submitting", async () => {
    const url = `${base}?captcha=visible&solveAfter=6000`;
    const page = await engine.run("browser_open", { run: "visible", url });
    expect(page).toContain("a human check (CAPTCHA) is on screen. Don't try to solve it and don't stop");
    await fillRequired(engine, "visible", page, url);
    const done = await engine.run("browser_submit", {
      run: "visible",
      page: url,
      ref: refOf(page, /"Submit application"/),
      label: "Submit application",
      answers: [],
    });
    expect(done).toContain("Thank you for applying!");
  }, 60_000);

  it("waits for a puzzle that appears only after submitting", async () => {
    const url = `${base}?captcha=after`;
    const page = await engine.run("browser_open", { run: "after", url });
    await fillRequired(engine, "after", page, url);
    const done = await engine.run("browser_submit", {
      run: "after",
      page: url,
      ref: refOf(page, /"Submit application"/),
      label: "Submit application",
      answers: [],
    });
    expect(done).toContain("Thank you for applying!");
  }, 60_000);

  it("sends nothing when nobody solves the check", async () => {
    const impatient = new PlaywrightEngine({
      mode: "window",
      profileDir: mkdtempSync(join(tmpdir(), "dostack-browser-")),
      headless: true,
      humanWaitSeconds: 2,
    });
    try {
      const url = `${base}?captcha=never`;
      const page = await impatient.run("browser_open", { run: "never", url });
      await fillRequired(impatient, "never", page, url);
      await expect(
        impatient.run("browser_submit", {
          run: "never",
          page: url,
          ref: refOf(page, /"Submit application"/),
          label: "Submit application",
          answers: [],
        }),
      ).rejects.toThrow(/Nothing was sent yet: a human check \(CAPTCHA\) on the form is waiting for the person/);
    } finally {
      await impatient.close();
    }
  }, 60_000);

  it("opens tabs in the person's running Chrome when it allows it, and leaves that Chrome open", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "dostack-chrome-"));
    await expect(
      new PlaywrightEngine({ mode: "attach", chromeDataDir: dataDir }).run("browser_open", { run: "x", url: base }),
    ).rejects.toThrow(TURN_ON_ATTACH);

    // Stands in for the person's everyday Chrome with remote debugging turned on.
    const chrome: ChildProcess = spawn(
      chromePath()!,
      ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dataDir}`, "--no-first-run", "about:blank"],
      { stdio: "ignore" },
    );
    try {
      for (let i = 0; i < 100 && !existsSync(join(dataDir, "DevToolsActivePort")); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const endpoint = await attachableChrome(dataDir);
      expect(endpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\//);

      const attached = new PlaywrightEngine({ mode: "auto", chromeDataDir: dataDir, profileDir: profile });
      const page = await attached.run("browser_open", { run: "attached", url: base });
      expect(page).toContain("Page: Software Engineer – Acme");
      await attached.close();
      // Only DoStack's tab closed: the person's Chrome is still running.
      expect(await attachableChrome(dataDir)).toBe(endpoint);
    } finally {
      const exited = new Promise((resolve) => chrome.once("exit", resolve));
      chrome.kill();
      await exited;
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 60_000);
});
