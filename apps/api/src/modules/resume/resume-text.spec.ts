import { describe, expect, it } from "vitest";
import { minimalPdf } from "../../../test/support/pdf";
import { resumeText, UnreadableResumeError } from "./resume-text";

const LINES = ["Ada Lovelace", "ada@example.com - +44 20 7946 0958", "Senior Engineer, Analytical Engines Ltd"];

describe("resumeText", () => {
  it("reads the text of a PDF", async () => {
    const text = await resumeText(minimalPdf(LINES), "application/pdf");
    for (const line of LINES) expect(text).toContain(line);
  });

  it("reads plain text and tidies whitespace", async () => {
    const text = await resumeText(Buffer.from(`${LINES.join("\r\n")}\n\n\n\n   Skills:\tTypeScript  `), "text/plain");
    expect(text).toBe(`${LINES.join("\n")}\n\nSkills: TypeScript`);
  });

  it("refuses files that aren't what they claim, or have no text", async () => {
    await expect(resumeText(Buffer.from("not a pdf at all, just words in a file"), "application/pdf")).rejects.toThrow(
      "This isn't a PDF file.",
    );
    await expect(
      resumeText(Buffer.from("plain"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ).rejects.toThrow("This isn't a Word file.");
    await expect(resumeText(minimalPdf([]), "application/pdf")).rejects.toBeInstanceOf(UnreadableResumeError);
    await expect(resumeText(Buffer.from("Ada"), "text/plain")).rejects.toThrow(/No text could be read/);
  });
});
