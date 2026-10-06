import { Module } from "@nestjs/common";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { ApprovalsController } from "./approvals.controller";
import { ApprovalsService } from "./approvals.service";
import { RunStreamService } from "./run-stream.service";
import { RunsController } from "./runs.controller";
import { RunsQueue } from "./runs.queue";
import { RunsService } from "./runs.service";

@Module({
  imports: [WorkspacesModule],
  controllers: [RunsController, ApprovalsController],
  providers: [RunsService, ApprovalsService, RunsQueue, RunStreamService],
  exports: [RunStreamService, ApprovalsService],
})
export class RunsModule {}
