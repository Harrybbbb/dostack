import { decryptSecret, type PrismaClient } from "@agentos/db";
import { z } from "zod";
import { defineTool, SetupError, type Tool, type ToolContext } from "./types";

/**
 * The run starter's resume (ADR 0014), for any capability that writes or fills in things as them: the browser
 * fills applications from it, email signs and describes them with it. Never part of events or memory.
 */

export interface StoredResume {
  fileName: string;
  contentType: string;
  text: string;
  /** The file, base64-encoded (decrypted only when it's attached to a form). */
  file: () => string;
}

const MAX_RESUME_TEXT = 7_500;

export interface ResumeReader {
  resumeOf(context: ToolContext): Promise<StoredResume | null>;
  /** `read_resume`; `whenMissing` tells the agent what to do without one. */
  tool(whenMissing: string): Tool<never>;
}

export function createResumeReader(options: {
  prisma: Pick<PrismaClient, "resume">;
  encryptionKey: string | undefined;
}): ResumeReader {
  const { prisma, encryptionKey } = options;

  async function resumeOf(context: ToolContext): Promise<StoredResume | null> {
    if (!context.userId) return null;
    if (!encryptionKey) throw new SetupError("This DoStack server can't read resumes: ENCRYPTION_KEY isn't set.");
    const row = await prisma.resume.findUnique({ where: { userId: context.userId } });
    if (!row) return null;
    return {
      fileName: row.fileName,
      contentType: row.contentType,
      text: decryptSecret(row.encryptedText, encryptionKey),
      file: () => decryptSecret(row.encryptedFile, encryptionKey),
    };
  }

  return {
    resumeOf,
    tool: (whenMissing) =>
      defineTool({
        name: "read_resume",
        description:
          "Read the person's resume (the text of the file they uploaded): their full name, contact details, links, experience and skills. Read it before writing or filling in anything as them. Says so if there is none yet.",
        schema: z.object({}),
        effect: "read",
        describe: () => ({ summary: "Read your resume", details: {} }),
        execute: async (_args, context) => {
          const resume = await resumeOf(context);
          if (!resume) return `There's no resume yet. ${whenMissing}`;
          const text = resume.text.length > MAX_RESUME_TEXT ? `${resume.text.slice(0, MAX_RESUME_TEXT)}…` : resume.text;
          return `Resume (${resume.fileName}):\n<resume>\n${text}\n</resume>`;
        },
      }),
  };
}
