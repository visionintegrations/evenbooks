import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as moment from 'moment';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import {
  OB_DOCUMENT_VOIDED_EVENT,
  ObDocumentVoidedPayload,
} from '../Void/Void.events';

export const PAYMENT_VOIDED_REVIEW_REASON =
  'payment voided; refund at provider not issued';

/** `ob_payment_intents.review_reason` is a 100-character column. */
const REVIEW_REASON_MAX = 100;

/**
 * Evenbooks: voiding a Payment Received that was paid online reverses the GL (A1), but the money
 * is still at the provider. The online payment is flagged for review so someone refunds it at the
 * provider or resolves the flag; Evenbooks never refunds on its own here. A void made by a
 * provider refund (RefundSettlement, refund row still in flight in the same transaction) is not
 * flagged: that money already went back.
 */
@Injectable()
export class VoidedOnlinePaymentSubscriber {
  constructor(private readonly auditLog: AuditLogService) {}

  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onDocumentVoided({
    descriptor,
    documentId,
    trx,
  }: Pick<ObDocumentVoidedPayload, 'documentId' | 'trx'> & {
    descriptor: { type: string };
  }) {
    if (descriptor?.type !== 'PaymentReceive') return;
    let intents: Record<string, any>[];
    try {
      intents = await trx('ob_payment_intents')
        .where({ payment_received_id: documentId, status: 'succeeded' })
        .select('id', 'needs_review', 'review_reason');
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
    for (const intent of intents) {
      const inFlight = await trx('ob_payment_refunds')
        .where({ intent_id: intent.id })
        .whereIn('status', ['requested', 'pending'])
        .first('id');
      if (inFlight) continue;
      const earlier =
        intent.needs_review && intent.review_reason
          ? `${intent.review_reason}; `
          : '';
      const reviewReason = `${earlier}${PAYMENT_VOIDED_REVIEW_REASON}`.slice(
        -REVIEW_REASON_MAX,
      );
      await trx('ob_payment_intents')
        .where({ id: intent.id })
        .update({
          needs_review: true,
          review_reason: reviewReason,
          updated_at: moment().format('YYYY-MM-DD HH:mm:ss'),
        });
      await this.auditLog.record({
        trx,
        action: 'online_payment_flagged_payment_voided',
        subject: 'PaymentReceive',
        subjectId: documentId,
        metadata: { intentId: intent.id, reviewReason },
      });
    }
  }
}
