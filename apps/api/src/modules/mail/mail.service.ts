import { Inject, Injectable, Logger } from "@nestjs/common";
import { API_CONFIG } from "../../config/config.module";
import { type ApiEnv } from "../../config/env.schema";
import { PrismaService } from "../../infrastructure/database/prisma.service";

export interface Email {
  to: string;
  subject: string;
  text: string;
}

/**
 * Outgoing email. `dev` stores messages in the dev mailbox (viewable in the
 * web app at /dev/mailbox); `console` only logs that a message was sent, never
 * its contents (they contain sign-in links). A real provider plugs in here.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    @Inject(API_CONFIG) private readonly env: ApiEnv,
    private readonly prisma: PrismaService,
  ) {}

  async send(email: Email): Promise<void> {
    if (this.env.MAIL_TRANSPORT === "dev") {
      await this.prisma.devEmail.create({ data: email });
      return;
    }
    this.logger.log({ subject: email.subject }, "Email sent (console transport; contents not logged)");
  }
}
