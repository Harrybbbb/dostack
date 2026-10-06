import { Module } from "@nestjs/common";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { AgentsController } from "./agents.controller";
import { AgentsService } from "./agents.service";

@Module({
  imports: [WorkspacesModule],
  controllers: [AgentsController],
  providers: [AgentsService],
})
export class AgentsModule {}
