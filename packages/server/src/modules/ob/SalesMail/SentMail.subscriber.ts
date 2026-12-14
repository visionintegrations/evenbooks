import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { SalesMailService } from './SalesMail.service';
import { sentDocId, SentDocType } from './SalesMail.rules';

type Payload = Record<string, any>;

/** Addresses and subject from the formatted options each engine module passes (field names differ). */
const sentDetails = (p: Payload) => {
  const opts =
    p.formattedMessageOptions ?? p.formattedOptions ?? p.messageOptions ?? {};
  const to = Array.isArray(opts.to) ? opts.to.map(String) : [];
  return {
    to,
    subject: typeof opts.subject === 'string' ? opts.subject : null,
  };
};

/**
 * Evenbooks M8 P3: records each sales-form email after the engine's mail transport accepted it (the engine
 * emits `on*MailSent` only after `transporter.send` resolves). A failed send records nothing. Logging must
 * never fail the send, so errors are swallowed and logged.
 */
@Injectable()
export class SentMailSubscriber {
  private readonly logger = new Logger(SentMailSubscriber.name);

  constructor(private readonly salesMail: SalesMailService) {}

  private async log(type: Exclude<SentDocType, 'statement'>, p: Payload) {
    const id = sentDocId(type, p);
    if (!id) return;
    const { to, subject } = sentDetails(p);
    try {
      await this.salesMail.record(type, id, to, subject);
    } catch (err) {
      this.logger.warn(`Could not record sent ${type} ${id}: ${String(err)}`);
    }
  }

  @OnEvent(events.saleInvoice.onMailSent)
  onInvoice(p: Payload) {
    return this.log('invoice', p);
  }

  @OnEvent(events.saleEstimate.onMailSent)
  onEstimate(p: Payload) {
    return this.log('estimate', p);
  }

  @OnEvent(events.saleReceipt.onMailSent)
  onReceipt(p: Payload) {
    return this.log('receipt', p);
  }

  @OnEvent(events.paymentReceive.onMailSent)
  onPayment(p: Payload) {
    return this.log('payment', p);
  }

  @OnEvent(events.creditNote.onMailSent)
  onCreditNote(p: Payload) {
    return this.log('credit_note', p);
  }
}
