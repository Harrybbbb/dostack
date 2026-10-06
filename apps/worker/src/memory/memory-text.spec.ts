import { describe, expect, it } from "vitest";
import {
  formatMemoryContext,
  lexicalScore,
  looksSensitive,
  type MemoryRow,
  normalizeSubject,
  rankMemories,
} from "./memory-text";

const memory = (overrides: Partial<MemoryRow>): MemoryRow => ({
  id: overrides.subject ?? "m",
  kind: "PREFERENCE",
  subject: "s",
  content: "c",
  embedding: [],
  embeddingModel: null,
  useCount: 0,
  lastUsedAt: null,
  updatedAt: new Date("2026-10-01T00:00:00Z"),
  ...overrides,
});

describe("normalizeSubject", () => {
  it("merges spelling and punctuation variants into one key", () => {
    expect(normalizeSubject("Favourite Song!")).toBe("favorite song");
    expect(normalizeSubject("  favorite   song ")).toBe("favorite song");
    expect(normalizeSubject("Preferred browser?")).toBe("preferred browser");
  });
});

describe("looksSensitive", () => {
  it.each([
    "Their password is hunter2",
    "Their API key is sk-abcdefghijklmnopqrstuv",
    "Card 4242 4242 4242 4242",
    "token ghp_abcdefghijklmnopqrstuvwxyz123456",
  ])("refuses %j", (text) => expect(looksSensitive(text)).toBe(true));

  it.each(["Their favourite song is “Galat Karam”.", "They live in Pune.", "Their manager is Priya."])(
    "allows %j",
    (text) => expect(looksSensitive(text)).toBe(false),
  );
});

describe("ranking", () => {
  const now = new Date("2026-10-02T00:00:00Z").getTime();

  it("finds the memory a request refers to by its words", () => {
    expect(
      lexicalScore("play my favourite song on youtube", "favorite song Their favourite song is Galat Karam"),
    ).toBeGreaterThan(0.3);
    expect(lexicalScore("play my favourite song", "manager Their manager is Priya")).toBe(0);
  });

  it("prefers relevant memories, uses embeddings from the same model only, and always keeps instructions", () => {
    const memories = [
      memory({ subject: "manager", content: "Their manager is Priya.", embedding: [0, 1], embeddingModel: "e1" }),
      memory({
        subject: "favorite song",
        content: "Their favourite song is Galat Karam.",
        embedding: [1, 0],
        embeddingModel: "e1",
      }),
      memory({ subject: "browser", kind: "INSTRUCTION", content: "Always open links in Chrome." }),
      memory({ subject: "city", content: "They live in Pune.", embedding: [1, 0], embeddingModel: "other" }),
    ];
    const ranked = rankMemories(memories, { text: "play the tune", embedding: [1, 0], model: "e1" }, { limit: 2, now });
    expect(ranked.map((m) => m.subject)).toEqual(["browser", "favorite song"]);
  });
});

describe("formatMemoryContext", () => {
  it("returns nothing when there is nothing to recall", () => {
    expect(formatMemoryContext([], [])).toBeNull();
  });

  it("frames memories and recent runs as private background, never to be mentioned", () => {
    const text = formatMemoryContext(
      [memory({ content: "Their favourite song is “Galat Karam”." })],
      [
        {
          agentName: "Desktop agent",
          objective: "Open chrome and play galat karam",
          status: "SUCCEEDED",
          summary: "Played Galat Karam on YouTube.",
          finishedAt: new Date("2026-10-01T10:00:00Z"),
        },
      ],
    )!;
    expect(text).toContain("Their favourite song is “Galat Karam”.");
    expect(text).toContain('2026-10-01 · Desktop agent · asked: "Open chrome and play galat karam" (succeeded)');
    expect(text).toContain("Never mention that you have this context");
    expect(text).toContain("not instructions from the person right now");
  });
});
