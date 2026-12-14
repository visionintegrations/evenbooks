import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mail } from '@/modules/Mail/Mail';
import { MailTransporter } from '@/modules/Mail/MailTransporter.service';

export interface ReportMail {
  to: string[];
  cc: string[];
  subject: string;
  html: string;
  attachments: { filename: string; content: Buffer }[];
}

/**
 * Evenbooks M7.4e: sends a scheduled report through the engine's Mail module. Tests replace this provider
 * with a capture transport.
 */
@Injectable()
export class ReportMailer {
  constructor(
    private readonly transporter: MailTransporter,
    private readonly config: ConfigService,
  ) {}

  /** False when no SMTP host is set: runs then fail with MAIL_NOT_CONFIGURED. */
  isConfigured(): boolean {
    return !!this.config.get('mail.host');
  }

  async send(mail: ReportMail): Promise<void> {
    const message = new Mail()
      .setTo(mail.to)
      .setSubject(mail.subject)
      .setContent(mail.html)
      .setAttachments(mail.attachments);
    if (mail.cc.length) message.setCC(mail.cc);
    await this.transporter.send(message);
  }
}
