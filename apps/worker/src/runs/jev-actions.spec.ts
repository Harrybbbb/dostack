import { describe, expect, it } from "vitest";
import { desktopCapability } from "../capabilities/desktop/desktop.capability";
import { type ChatModel, type DecisionAnswer } from "../models/types";
import { actionQuestions, readActions, spans, writeContent } from "./jev-actions";

/** jev's answers, written the way it returns them: `pick("action", "open_app")` etc. per part. */
function answers(parts: Record<string, string | number>[]): Record<string, DecisionAnswer> {
  const out: Record<string, DecisionAnswer> = {};
  parts.forEach((part, i) => {
    const defaults = {
      app: "none",
      place: "none",
      name: "none",
      play: "none",
      site: "none",
      title: "none",
      earlier: 0.05,
      write: 0.05,
    };
    for (const [field, value] of Object.entries({ ...defaults, ...part })) {
      const key = `act_${i + 1}_${field}`;
      out[key] =
        typeof value === "number"
          ? { type: "noul", noul: value }
          : { type: "choice", choice: value, probabilities: { [value]: 0.95 }, confidence: 0.9 };
    }
  });
  return out;
}

describe("jev actions", () => {
  it("asks every question for every part in one set, with spans of the person's own words", () => {
    const questions = actionQuestions(["put a folder called invoices in documents", "open it in finder"], ["Finder"]);
    expect(Object.keys(questions)).toHaveLength(20);
    expect(questions.act_1_name).toMatchObject({ type: "choice" });
    const options = Object.keys((questions.act_1_name as { criteria: Record<string, unknown> }).criteria);
    expect(options).toContain("invoices");
    expect(options).toContain("none");
    expect(options).not.toContain("called"); // filler words never start or end a span
    const volume = actionQuestions(["set the volume to 35 percent"], [])["act_1_volume"] as {
      criteria: Record<string, unknown>;
    };
    expect(Object.keys(volume.criteria)).toEqual(["35", "louder", "quieter", "mute", "unmute", "none"]);
    for (const question of Object.values(questions)) {
      if (question.type === "choice") expect(Object.keys(question.criteria).length).toBeLessThanOrEqual(255);
    }
  });

  it("keeps spans within jev's option limit", () => {
    expect(spans(Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ")).length).toBeLessThanOrEqual(254);
  });

  it("builds ordered calls, resolving 'it' to what the request made", () => {
    const calls = readActions(
      ["put a folder called invoices in documents", "open it in finder", "add a readme.md"],
      answers([
        { action: "create_folder", name: "invoices", place: "documents" },
        { action: "open_in_app", app: "Finder", earlier: 0.97 },
        { action: "create_file", name: "readme.md" },
      ]),
    );
    expect(calls).toEqual([
      { name: "create_folder", args: { path: "~/Documents/invoices" } },
      { name: "open_in_app", args: { path: "~/Documents/invoices", app: "Finder" } },
      { name: "create_file", args: { path: "~/Documents/invoices/readme.md", content: "" } },
    ]);
  });

  it("covers apps, websites, YouTube, notes and reminders, and marks what OpenAI must write", () => {
    expect(
      readActions(["play galat karam on youtube"], answers([{ action: "play_youtube", play: "galat karam" }])),
    ).toEqual([{ name: "play_youtube", args: { query: "galat karam" } }]);
    expect(readActions(["open github.com"], answers([{ action: "open_url", site: "github.com" }]))).toEqual([
      { name: "open_url", args: { url: "https://github.com" } },
    ]);
    expect(readActions(["launch spotify"], answers([{ action: "open_app", name: "spotify" }]))).toEqual([
      { name: "open_app", args: { name: "Spotify" } },
    ]);
    expect(readActions(["reduce the volume to 50%"], answers([{ action: "set_volume", volume: "50" }]))).toEqual([
      { name: "set_volume", args: { change: "set", percent: 50 } },
    ]);
    expect(readActions(["turn it down a bit"], answers([{ action: "set_volume", volume: "quieter" }]))).toEqual([
      { name: "set_volume", args: { change: "quieter" } },
    ]);
    expect(readActions(["remind me to buy milk"], answers([{ action: "create_reminder", title: "buy milk" }]))).toEqual(
      [{ name: "create_reminder", args: { title: "buy milk" } }],
    );
    expect(
      readActions(["create a note with three dinner ideas"], answers([{ action: "create_note", write: 0.98 }])),
    ).toEqual([
      { name: "create_note", args: {}, write: { kind: "note", request: "create a note with three dinner ideas" } },
    ]);
  });

  it.each([
    ["anything that isn't one of these actions", [{ action: "other" }]],
    ["an unsure action", [{ action: "open_app", app: "Safari", __low: 1 }]],
    ["an app it couldn't name", [{ action: "open_app", name: "my latest email" }]],
    ["a folder without a place", [{ action: "create_folder", name: "demo" }]],
    ["a hidden or nested name", [{ action: "create_folder", name: ".ssh", place: "desktop" }]],
    ["'it' with nothing made earlier", [{ action: "open_in_app", app: "Finder", earlier: 0.97 }]],
    ["a website that isn't an address", [{ action: "open_url", site: "the news" }]],
    ["a reminder with a time (dates stay with the model)", [{ action: "create_reminder", title: "call mom tomorrow" }]],
  ] as [string, Record<string, string | number>[]][])("leaves %s to the model", (_label, parts) => {
    const given = answers(parts);
    if (parts[0]!.__low) (given.act_1_action as { confidence: number }).confidence = 0.6;
    const clause = parts[0]!.action === "create_reminder" ? "remind me to call mom tomorrow" : "x";
    expect(readActions([clause], given)).toBeNull();
  });

  it("leaves the request to the model when answers are missing (jev didn't get the questions)", () => {
    expect(readActions(["open safari"], {})).toBeNull();
  });

  it("only produces calls the desktop tools accept", () => {
    const tools = new Map(desktopCapability.tools.map((tool) => [tool.name, tool]));
    const calls = readActions(
      ["put a folder called invoices in documents", "open it in finder", "add index.html", "open github.com"],
      answers([
        { action: "create_folder", name: "invoices", place: "documents" },
        { action: "open_in_app", app: "Finder", earlier: 0.97 },
        { action: "create_file", name: "index.html" },
        { action: "open_url", site: "github.com" },
      ]),
    );
    for (const call of calls ?? []) expect(tools.get(call.name)?.schema.safeParse(call.args).success).toBe(true);
    expect(calls?.[2]?.args.content).toContain("<title>invoices</title>");
  });

  it("has OpenAI write only the content, and refuses replies that aren't the expected JSON", async () => {
    const reply = (content: string): ChatModel => ({
      complete: async () => ({ message: { role: "assistant", content }, usage: { input: 5, output: 9 } }),
    });
    const action = { name: "create_note" as const, args: {}, write: { kind: "note" as const, request: "a note" } };
    const written = await writeContent(reply('{"title":"Dinner ideas","body":"Tacos\\nRisotto\\nCurry"}'), action, {
      objective: "create a note with three dinner ideas",
      spoken: true,
    });
    expect(written?.args).toEqual({ title: "Dinner ideas", body: "Tacos\nRisotto\nCurry" });
    expect(
      await writeContent(reply("Sure! Here are some ideas"), action, { objective: "x", spoken: false }),
    ).toBeNull();
  });
});
