import {
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { RESUME_MAX_BYTES, type Resume, type ResumeState, type UploadResumeRequest } from "@agentos/contracts";
import { decryptSecret, encryptSecret } from "@agentos/db";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/database/prisma.service";
import { type AuthContext } from "../auth/auth.decorators";
import { ApprovalsService, RESUME_ACTION } from "../runs/approvals.service";
import { resumeText, UnreadableResumeError } from "./resume-text";

const PREVIEW = 600;

function resumeNotFound(): NotFoundException {
  return new NotFoundException({ code: "RESUME_NOT_FOUND", message: "You haven't uploaded a resume yet." });
}

/** A person's resume (ADR 0014): stored encrypted, never sent back except a short text preview to its owner. */
@Injectable()
export class ResumeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
    @Inject(API_CONFIG) private readonly env: ApiEnv,
  ) {}

  async get(auth: AuthContext): Promise<ResumeState> {
    const row = await this.prisma.resume.findUnique({ where: { userId: auth.user.id } });
    return { resume: row ? this.toResume(row) : null };
  }

  async upload(auth: AuthContext, request: UploadResumeRequest): Promise<Resume> {
    const bytes = Buffer.from(request.data, "base64");
    if (bytes.length === 0) {
      throw new UnprocessableEntityException({ code: "RESUME_UNREADABLE", message: "The file is empty." });
    }
    if (bytes.length > RESUME_MAX_BYTES) {
      throw new PayloadTooLargeException({ code: "RESUME_TOO_LARGE", message: "Use a file of at most 5 MB." });
    }
    let text: string;
    try {
      text = await resumeText(bytes, request.contentType);
    } catch (error) {
      if (error instanceof UnreadableResumeError) {
        throw new UnprocessableEntityException({ code: "RESUME_UNREADABLE", message: error.message });
      }
      throw error;
    }
    const key = this.env.ENCRYPTION_KEY;
    const data = {
      fileName: request.fileName,
      contentType: request.contentType,
      size: bytes.length,
      encryptedFile: encryptSecret(request.data, key),
      encryptedText: encryptSecret(text, key),
    };
    const row = await this.prisma.resume.upsert({
      where: { userId: auth.user.id },
      create: { userId: auth.user.id, ...data },
      update: data,
    });
    return { ...this.toResume(row), resumedRuns: await this.resumeWaitingRuns(auth.user.id) };
  }

  async remove(auth: AuthContext): Promise<void> {
    const { count } = await this.prisma.resume.deleteMany({ where: { userId: auth.user.id } });
    if (count === 0) throw resumeNotFound();
  }

  /** Runs this person started that paused to ask for a resume continue now that there is one. */
  private async resumeWaitingRuns(userId: string): Promise<number> {
    const waiting = await this.prisma.approvalRequest.findMany({
      where: { status: "PENDING", action: RESUME_ACTION, run: { createdById: userId } },
      select: { id: true, runId: true, workspaceId: true },
    });
    const runs = new Set<string>();
    for (const approval of waiting) {
      const member = await this.prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: approval.workspaceId, userId } },
        select: { role: true },
      });
      if (!member) continue;
      try {
        await this.approvals.approve({ workspaceId: approval.workspaceId, userId, role: member.role }, approval.id, {});
        runs.add(approval.runId);
      } catch {
        // Decided elsewhere meanwhile (or the run ended): nothing to resume.
      }
    }
    return runs.size;
  }

  private toResume(row: {
    fileName: string;
    contentType: string;
    size: number;
    encryptedText: string;
    updatedAt: Date;
  }): Resume {
    const text = decryptSecret(row.encryptedText, this.env.ENCRYPTION_KEY);
    return {
      fileName: row.fileName,
      contentType: row.contentType as Resume["contentType"],
      size: row.size,
      preview: text.length > PREVIEW ? `${text.slice(0, PREVIEW)}…` : text,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
