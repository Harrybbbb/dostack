import { Controller, Get, Module } from "@nestjs/common";
import { type VoiceStatus } from "@agentos/contracts";
import { VoiceGateway } from "./voice.gateway";

@Controller("voice")
export class VoiceController {
  constructor(private readonly gateway: VoiceGateway) {}

  /** Whether voice commands can be used here (the web app hides the microphone otherwise). */
  @Get()
  status(): VoiceStatus {
    return { available: this.gateway.available };
  }
}

@Module({
  controllers: [VoiceController],
  providers: [VoiceGateway],
})
export class VoiceModule {}
