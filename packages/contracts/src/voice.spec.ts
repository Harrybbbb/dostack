import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  addressedAgent,
  matchesHotkey,
  VOICE_HOTKEY,
  nameWords,
  classifyUtterance,
  PhraseBatcher,
  soundsComplete,
  UtteranceAssembler,
  voiceServerMessageSchema,
} from "./voice";

const t = (text: string, isFinal: boolean, speechFinal = false) =>
  ({ type: "transcript", text, isFinal, speechFinal }) as const;

describe("UtteranceAssembler", () => {
  it("emits a phrase as soon as the speaker pauses, joining final segments", () => {
    const a = new UtteranceAssembler();
    expect(a.push(t("open", false))).toBeNull();
    expect(a.pending).toBe("open");
    expect(a.push(t("open chrome", true))).toBeNull();
    expect(a.push(t("and play", false))).toBeNull();
    expect(a.pending).toBe("open chrome and play");
    expect(a.push(t("and play galat karam", true, true))).toBe("open chrome and play galat karam");
    expect(a.pending).toBe("");
  });

  it("flushes pending finals on utterance end and ignores empty ones", () => {
    const a = new UtteranceAssembler();
    a.push(t("play my favourite song", true));
    expect(a.push({ type: "utterance_end" })).toBe("play my favourite song");
    expect(a.push({ type: "utterance_end" })).toBeNull();
    expect(a.push(t("  ", true, true))).toBeNull();
  });
});

describe("classifyUtterance", () => {
  it.each(["stop", "Stop.", "cancel it", "never mind", "okay stop", "Abort!"])("%s stops the run", (text) => {
    expect(classifyUtterance(text)).toEqual({ kind: "stop" });
  });

  it.each(["yes", "Yes, go ahead.", "approve it", "do it", "okay go ahead"])("%j approves", (text) => {
    expect(classifyUtterance(text).kind).toBe("approve");
  });

  it.each(["no", "No, don't.", "reject", "don't do that"])("%j rejects", (text) => {
    expect(classifyUtterance(text).kind).toBe("reject");
  });

  it.each(["um", "uh.", "okay", "a", "  ", "Okay. Okay.", "uh, hello?", "Hello? Hello."])(
    "ignores filler %j",
    (text) => {
      expect(classifyUtterance(text)).toEqual({ kind: "ignore" });
    },
  );

  it.each(["stop the music", "open chrome", "cancel my 3pm meeting"])("treats %j as an instruction", (text) => {
    expect(classifyUtterance(text)).toEqual({ kind: "say", text });
  });
});

describe("voiceServerMessageSchema", () => {
  it("rejects unknown shapes", () => {
    expect(voiceServerMessageSchema.safeParse({ type: "transcript", text: "x" }).success).toBe(false);
    expect(voiceServerMessageSchema.safeParse({ type: "metadata", model: "x" }).success).toBe(false);
  });
});

describe("PhraseBatcher", () => {
  it("waits for the whole request, extending while the person keeps talking", () => {
    const b = new PhraseBatcher(1_000);
    b.push("Create a new folder on my desktop", 0);
    expect(b.due(500)).toBeNull();
    b.activity(true, 600); // they started the next part
    expect(b.due(5_000)).toBeNull();
    b.push("and open it in VS Code", 1_500);
    expect(b.due(2_000)).toBeNull();
    expect(b.due(2_600)).toBe("Create a new folder on my desktop and open it in VS Code");
    expect(b.pending).toBe(false);
  });

  it("starts sooner when the request sounds finished, and waits the full pause when it leads on", () => {
    const b = new PhraseBatcher(1_200, 700);
    b.push("Create a folder called demo on my desktop and open it in VS Code.", 0);
    expect(b.due(600)).toBeNull();
    expect(b.due(700)).toBe("Create a folder called demo on my desktop and open it in VS Code.");

    b.push("Create a folder on my desktop and.", 0);
    expect(b.due(700)).toBeNull();
    expect(b.due(1_200)).toBe("Create a folder on my desktop and.");
  });
});

describe("soundsComplete", () => {
  it.each([
    ["Open Safari.", true],
    ["Create an index.html file!", true],
    ['Play "Galat Karam."', true],
    ["Open Safari", false],
    ["Create a folder called.", false],
    ["Open it in VS Code and.", false],
    ["Create a folder on my desktop,", false],
  ])("%s → %s", (text, expected) => {
    expect(soundsComplete(text)).toBe(expected);
  });
});

describe("addressedAgent (shared cases with the CLI)", () => {
  const fixture = JSON.parse(readFileSync(join(__dirname, "../fixtures/addressed-agent.json"), "utf8")) as {
    agents: string[];
    cases: { text: string; agent: string | null; rest?: string }[];
  };
  const agents = fixture.agents.map((name) => ({ name }));

  it.each(fixture.cases)("$text", ({ text, agent, rest }) => {
    const found = addressedAgent(text, agents);
    if (agent === null) expect(found).toBeNull();
    else expect(found).toEqual({ agent: { name: agent }, text: rest });
  });

  it("forgives one misheard letter only in longer words", () => {
    expect(nameWords("Héllo, PR-Reviewer!")).toEqual(["hello", "pr", "reviewer"]);
    expect(addressedAgent("Jbs, apply", [{ name: "Jobs" }])).toBeNull();
  });
});

describe("matchesHotkey", () => {
  const press = (code: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>>) => ({
    code,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
  });

  it("matches the Mac shortcut by key position, with exactly its modifiers", () => {
    const keys = VOICE_HOTKEY.mac.keys;
    expect(matchesHotkey(press("KeyD", { ctrlKey: true, altKey: true, metaKey: true }), keys)).toBe(true);
    expect(matchesHotkey(press("KeyD", { ctrlKey: true, altKey: true, metaKey: true, shiftKey: true }), keys)).toBe(
      false,
    );
    expect(matchesHotkey(press("KeyD", { ctrlKey: true, metaKey: true }), keys)).toBe(false); // look up a word
    expect(matchesHotkey(press("KeyS", { ctrlKey: true, altKey: true, metaKey: true }), keys)).toBe(false);
  });

  it("matches the Windows shortcut and custom ones", () => {
    expect(matchesHotkey(press("Space", { ctrlKey: true, altKey: true }), VOICE_HOTKEY.windows.keys)).toBe(true);
    expect(matchesHotkey(press("F9", { ctrlKey: true, shiftKey: true }), "ctrl+shift+f9")).toBe(true);
    expect(matchesHotkey(press("Digit7", { altKey: true, metaKey: true }), "alt+cmd+7")).toBe(true);
  });
});
