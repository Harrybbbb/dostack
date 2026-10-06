import { describe, expect, it } from "vitest";
import { redactInternals } from "./redact";

describe("redactInternals", () => {
  it("replaces tool names with plain words", () => {
    expect(redactInternals("I used play_youtube and then run_applescript.")).toBe("I used YouTube and then a script.");
    expect(redactInternals("Called create_note with the brief.")).toBe("Called Notes with the brief.");
  });

  it("hides the models and companies behind the agent", () => {
    expect(redactInternals("I'm built on OpenAI's gpt-5 and checked with jev (TypeSafe System One).")).not.toMatch(
      /OpenAI|gpt-5|jev|TypeSafe|System One/,
    );
    expect(redactInternals("Claude Code made the change via AppleScript")).toBe(
      "the coding assistant made the change via a script",
    );
    expect(redactInternals("Set OPENAI_API_KEY in .env")).toBe("Set a setting in .env");
  });

  it("leaves ordinary text alone", () => {
    const text = "Created the note “Cow – Brief” in Notes and opened YouTube.";
    expect(redactInternals(text)).toBe(text);
  });
});
