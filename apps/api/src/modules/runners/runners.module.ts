import { Module } from "@nestjs/common";
import { RunsModule } from "../runs/runs.module";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { RunnerAuthGuard } from "./runner-auth.guard";
import { RunnerProtocolController, WorkspaceRunnersController } from "./runners.controller";
import { RunnersService } from "./runners.service";

@Module({
  imports: [WorkspacesModule, RunsModule],
  controllers: [WorkspaceRunnersController, RunnerProtocolController],
  providers: [RunnersService, RunnerAuthGuard],
})
export class RunnersModule {}
