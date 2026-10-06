import { Module } from "@nestjs/common";
import { WorkspacesModule } from "../workspaces/workspaces.module";
import { GoogleCallbackController, IntegrationsController } from "./integrations.controller";
import { IntegrationsService } from "./integrations.service";

@Module({
  imports: [WorkspacesModule],
  controllers: [IntegrationsController, GoogleCallbackController],
  providers: [IntegrationsService],
})
export class IntegrationsModule {}
