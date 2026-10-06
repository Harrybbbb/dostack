import { Module } from "@nestjs/common";
import { RunsModule } from "../runs/runs.module";
import { HeartbeatService } from "./heartbeat.service";

@Module({
  imports: [RunsModule],
  providers: [HeartbeatService],
})
export class HeartbeatModule {}
