/**
 * Writing that goes out in the person's name (form answers, cover letters, emails). People read these as the
 * person speaking: they must sound like a real person wrote them, and never carry template gaps.
 */

/** Instructions for any capability that writes as the person. */
export const WRITING_AS_THE_PERSON = [
  "Writing as the person (form answers, cover letters, emails, messages):",
  "- Sound like them, not like an AI: first person, plain everyday words, short and medium sentences, a natural and confident tone. Contractions are fine.",
  "- Be specific: name real projects, products, numbers and tools from their resume or request, and say one concrete thing about this company or role (from the posting or their site) when it's for them. A reader should feel it could only have been written for this job.",
  "- Plain prose: no bullet points, headings, bold text or emoji unless the form asks for a list. No em dashes (—) anywhere, subject lines included; use commas, colons or full stops.",
  "- Avoid filler and stock phrases: passionate, excited to, leverage, robust, seamless, cutting-edge, end-to-end or end to end, owned … end to end, spearheaded, synergy, delve, thrive, dynamic, I hope this finds you well, I am writing to express, in today's fast-paced world, don't hesitate to reach out.",
  "- Keep it the right length: form answers about 60–120 words unless the field asks for more or less; cover letters 150–250 words; emails 80–150 words.",
  "- Write names in normal capitalization (Harsh Birla, not HARSH BIRLA), even when the resume uses capitals.",
  "- Never write placeholders such as [Your Name], [Email], [Company] or <phone>. Use the person's real details (their name and email are given above; read_resume has the rest). Leave out anything you don't know rather than inventing it.",
  "- When the person gave their own wording (in the request or a note), use it as they wrote it, fixing only obvious typos.",
  "- Never claim things the person didn't say: that they read, watched or listened to something, met someone, used the product, or feel a certain way about the company. Stick to what their resume, their request and the company's own pages show.",
].join("\n");

const PLACEHOLDER =
  /\[(?:\s*(?:your|my|the|insert|enter|add)\b[^\]\n]{0,40}|\s*(?:name|full name|email|e-mail|phone|phone number|company|company name|hiring manager|recipient|position|role|title|job title|date|link|linkedin|github|portfolio|address|city|signature)\s*)\]|\{\{[^}\n]{1,40}\}\}|<\s*(?:your|insert)\b[^>\n]{0,40}>/i;

/** The first template gap in a text ("[Your Name]", "{{company}}"), or null when there is none. */
export function placeholderIn(text: string): string | null {
  return PLACEHOLDER.exec(text)?.[0] ?? null;
}

/** For schemas: refuses text with template gaps, telling the model what to do instead. */
export const NO_PLACEHOLDERS = {
  check: (text: string) => placeholderIn(text) === null,
  message:
    "Contains a placeholder like [Your Name]: write the real details instead (the person's name and email are given; read_resume has the rest), or leave that part out.",
};
