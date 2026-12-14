import { Injectable, Logger } from '@nestjs/common';
import { Mail } from '@/modules/Mail/Mail';
import { MailTransporter } from '@/modules/Mail/MailTransporter.service';
import { StatementsService } from '@/modules/ob/Statements/Statements.service';
import { StatementsPdfService } from '@/modules/ob/Statements/StatementsPdf.service';
import { SendStatementMailDto } from './dtos/SalesMail.dto';
import { SalesMailService } from './SalesMail.service';
import {
  recipientList,
  SALES_MAIL_ERRORS,
  salesMailError,
} from './SalesMail.rules';

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** The typed message as escaped HTML (the user's text is never interpreted as markup). */
export const statementMailHtml = (message: string) =>
  `<p>${escapeHtml(message).replace(/\r?\n/g, '<br>')}</p>`;

/**
 * Evenbooks M8 P3: emails one customer statement (B3 deferred this). Unlike the engine's queued form mail,
 * this sends synchronously so the user sees a failure at once, then records the send in `ob_sent_mails`.
 */
@Injectable()
export class StatementMailService {
  private readonly logger = new Logger(StatementMailService.name);

  constructor(
    private readonly statements: StatementsService,
    private readonly pdf: StatementsPdfService,
    private readonly transporter: MailTransporter,
    private readonly salesMail: SalesMailService,
  ) {}

  async send(customerId: number, dto: SendStatementMailDto) {
    if (!this.salesMail.isConfigured())
      throw salesMailError(SALES_MAIL_ERRORS.MAIL_NOT_CONFIGURED);
    const to = recipientList(dto.to);
    const cc = recipientList(dto.cc);
    if (to.length === 0)
      throw salesMailError(SALES_MAIL_ERRORS.MAIL_RECIPIENT_REQUIRED);

    const { to: _to, cc: _cc, subject, message, attachPdf, ...query } = dto;
    const st = await this.statements.preview(customerId, query);
    const mail = new Mail()
      .setTo(to)
      .setSubject(subject)
      .setContent(statementMailHtml(message ?? ''));
    if (cc.length) mail.setCC(cc);
    if (attachPdf !== false) {
      const buffer = await this.pdf.pdf(st as any);
      mail.setAttachments([
        { filename: `statement-${st.statementDate}.pdf`, content: buffer },
      ]);
    }
    try {
      await this.transporter.send(mail);
    } catch (err) {
      this.logger.warn(`Statement mail failed: ${String(err)}`);
      throw salesMailError(SALES_MAIL_ERRORS.MAIL_SEND_FAILED);
    }
    // The email has gone: a failed log insert must not turn into an error (a retry would mail twice).
    try {
      await this.salesMail.record('statement', customerId, to, subject);
    } catch (err) {
      this.logger.warn(
        `Could not record sent statement ${customerId}: ${String(err)}`,
      );
    }
    return { sent: true, to };
  }
}
