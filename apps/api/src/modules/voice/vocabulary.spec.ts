import { describe, expect, it } from "vitest";
import { deepgramListenUrl } from "./deepgram";
import { buildKeyterms, COMMON_TERMS, quotedNames } from "./vocabulary";

describe("voice vocabulary", () => {
  it("pulls short quoted names out of memories", () => {
    expect(quotedNames("Their favourite song is “Galat Karam”.")).toEqual(["Galat Karam"]);
    expect(quotedNames('Their manager is "Priya" and the project is "a very long name that keeps going on"')).toEqual([
      "Priya",
    ]);
  });

  it("puts the person's own words first, dedupes, and caps the list", () => {
    const terms = buildKeyterms({ agentNames: ["PR reviewer", "vs code"], memories: ["Loves “Galat Karam”."] });
    expect(terms.slice(0, 3)).toEqual(["PR reviewer", "vs code", "Galat Karam"]);
    expect(terms.filter((t) => t.toLowerCase() === "vs code")).toHaveLength(1);
    expect(buildKeyterms({ agentNames: Array.from({ length: 200 }, (_, i) => `Agent ${i}`) })).toHaveLength(80);
    expect(buildKeyterms()).toHaveLength(COMMON_TERMS.length);
  });

  it("sends keyterms only to Nova-3 models", () => {
    const base = { url: "wss://api.deepgram.com/v1/listen", language: "multi", keyterms: ["VS Code", "Galat Karam"] };
    expect(new URL(deepgramListenUrl({ ...base, model: "nova-3" })).searchParams.getAll("keyterm")).toEqual([
      "VS Code",
      "Galat Karam",
    ]);
    expect(new URL(deepgramListenUrl({ ...base, model: "nova-2" })).searchParams.getAll("keyterm")).toEqual([]);
  });
});
