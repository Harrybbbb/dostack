import { Body, Controller, Delete, Get, HttpCode, Put } from "@nestjs/common";
import { type Resume, type ResumeState, type UploadResumeRequest, uploadResumeRequestSchema } from "@agentos/contracts";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { type AuthContext, CurrentAuth } from "../auth/auth.decorators";
import { ResumeService } from "./resume.service";

/** The signed-in person's resume (ADR 0014). Uploads take a larger body limit (see bootstrap). */
@Controller("me/resume")
export class ResumeController {
  constructor(private readonly resumes: ResumeService) {}

  @Get()
  get(@CurrentAuth() auth: AuthContext): Promise<ResumeState> {
    return this.resumes.get(auth);
  }

  @Put()
  upload(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(uploadResumeRequestSchema)) body: UploadResumeRequest,
  ): Promise<Resume> {
    return this.resumes.upload(auth, body);
  }

  @Delete()
  @HttpCode(204)
  async remove(@CurrentAuth() auth: AuthContext): Promise<void> {
    await this.resumes.remove(auth);
  }
}
