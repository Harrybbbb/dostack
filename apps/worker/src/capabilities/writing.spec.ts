import { describe, expect, it } from "vitest";
import { placeholderIn, WRITING_AS_THE_PERSON } from "./writing";

describe("placeholderIn", () => {
  it.each([
    ["Thanks,\n[Your Name]", "[Your Name]"],
    ["[Email] | [Phone]", "[Email]"],
    ["Dear [Hiring Manager],", "[Hiring Manager]"],
    ["I'd love to join [Company Name].", "[Company Name]"],
    ["Hi {{first_name}},", "{{first_name}}"],
    ["Call me on <your phone>", "<your phone>"],
    ["[insert portfolio link]", "[insert portfolio link]"],
  ])("finds %j", (text, found) => {
    expect(placeholderIn(text)).toBe(found);
  });

  it.each([
    "Thanks,\nHarsh Birla\nharshbirla.dev@gmail.com",
    "See the paper [1] and the Remote [India] tag.",
    "Arrays like a[i] and map<string, number> are fine.",
    "Remote (India), 20–25 LPA",
  ])("leaves real text alone: %j", (text) => {
    expect(placeholderIn(text)).toBeNull();
  });

  it("asks for natural, specific writing without template gaps", () => {
    expect(WRITING_AS_THE_PERSON).toContain("No em dashes");
    expect(WRITING_AS_THE_PERSON).toContain("Never write placeholders");
  });
});
