import { type ResumeContentType } from "@agentos/contracts";

/** Shortest text that counts as a readable resume (a scanned PDF has none). */
export const MIN_RESUME_TEXT = 40;

export class UnreadableResumeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnreadableResumeError";
  }
}

/**
 * The text of a resume file (ADR 0014), read once on upload so agents get plain text and an unreadable file
 * is refused right away. The bytes must really be the declared format, whatever the file is called.
 */
export async function resumeText(bytes: Buffer, contentType: ResumeContentType): Promise<string> {
  let text: string;
  if (contentType === "application/pdf") {
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new UnreadableResumeError("This isn't a PDF file.");
    const { extractText, getDocumentProxy } = await import("unpdf");
    try {
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      text = (await extractText(pdf, { mergePages: true })).text;
    } catch {
      throw new UnreadableResumeError("This PDF couldn't be read. Try exporting it again, or upload a Word file.");
    }
  } else if (contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    if (bytes.subarray(0, 2).toString("latin1") !== "PK") throw new UnreadableResumeError("This isn't a Word file.");
    const mammoth = await import("mammoth");
    try {
      text = (await mammoth.extractRawText({ buffer: bytes })).value;
    } catch {
      throw new UnreadableResumeError("This Word file couldn't be read. Try saving it again, or upload a PDF.");
    }
  } else {
    text = bytes.toString("utf8");
    if (text.includes("\u0000") || text.includes("�")) throw new UnreadableResumeError("This isn't a text file.");
  }
  const clean = text
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (clean.length < MIN_RESUME_TEXT) {
    throw new UnreadableResumeError(
      "No text could be read from this file (a scanned image?). Upload a PDF exported from a document, a Word file, or text.",
    );
  }
  return clean;
}
