import { describe, expect, it } from "vitest";
import { modelView } from "./task-executor";

describe("modelView", () => {
  const page = (n: number) => `Page: Job ${n}\nAddress: https://jobs.lever.co/acme/${n}\n${"field\n".repeat(200)}`;
  const messages = [
    { role: "system" as const, content: "rules" },
    { role: "user" as const, content: "Task: apply" },
    ...[1, 2, 3, 4, 5].flatMap((n) => [
      {
        role: "assistant" as const,
        content: null,
        toolCalls: [{ id: `c${n}`, name: n === 1 ? "read_resume" : "read_page", arguments: "{}" }],
      },
      { role: "tool" as const, toolCallId: `c${n}`, content: n === 1 ? `RESUME ${"x".repeat(2_000)}` : page(n) },
    ]),
  ];

  it("shortens old page reads but keeps the latest ones and the resume whole", () => {
    const view = modelView(messages, { keepLatest: 3, keep: ["read_resume"] });
    const results = view.filter((m) => m.role === "tool").map((m) => m.content);
    expect(results[0]).toBe(messages[3]!.role === "tool" ? messages[3]!.content : ""); // the resume
    expect(results[1]).toBe(
      "Page: Job 2\nAddress: https://jobs.lever.co/acme/2\nfield\n[Older result shortened to save room. It may be out of date; read the page again if you need it.]",
    );
    expect(results.slice(2)).toEqual([page(3), page(4), page(5)]);
    expect(messages.filter((m) => m.role === "tool")[1]!.content).toBe(page(2)); // the stored transcript is untouched
  });

  it("leaves everything as it is for capabilities that don't ask for it", () => {
    expect(modelView(messages, undefined)).toEqual(messages);
  });
});
