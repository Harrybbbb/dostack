import { describe, expect, it } from "vitest";
import { diffWithinBudget } from "./jev-github";

const file = (filename: string, size: number, attention: number | null) => ({
  filename,
  status: "modified",
  additions: size,
  deletions: 0,
  patch: `${filename}:`.padEnd(size, "x"),
  attention,
});

describe("diffWithinBudget", () => {
  it("spends the budget on the files that need careful review, even ones too big to fit whole", () => {
    const text = diffWithinBudget(
      [
        file("src/http.ts", 30_000, 0.92), // bigger than the whole budget
        file("src/handler.ts", 5_000, 0.88),
        file("src/http.test.ts", 4_000, 0.1),
      ],
      12_000,
    );
    expect(text).toContain(`src/handler.ts:${"x".repeat(4_985)}\n`); // whole
    expect(text).toMatch(
      /src\/http\.ts \(modified, \+30000 -0\) — needs careful review\nsrc\/http\.ts:x+\n… \[rest of this file's diff truncated\]/,
    );
    expect(text).toContain("src/http.test.ts (modified, +4000 -0) — low risk\n… [diff truncated]");
    expect(text.length).toBeLessThan(12_500);
  });

  it("keeps GitHub's order and whole diffs while they fit when there's no triage", () => {
    const text = diffWithinBudget(
      [file("a.ts", 100, null), file("b.ts", 20_000, null), file("c.ts", 100, null)],
      1_000,
    );
    expect(text.indexOf("a.ts")).toBeLessThan(text.indexOf("b.ts"));
    expect(text).toContain("b.ts (modified, +20000 -0)\n… [diff truncated]");
    expect(text).toContain("c.ts:"); // small files after a big one still fit
  });
});
