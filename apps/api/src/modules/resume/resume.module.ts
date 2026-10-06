import { Module } from "@nestjs/common";
import { RunsModule } from "../runs/runs.module";
import { ResumeController } from "./resume.controller";
import { ResumeService } from "./resume.service";

@Module({
  imports: [RunsModule],
  controllers: [ResumeController],
  providers: [ResumeService],
})
export class ResumeModule {}
