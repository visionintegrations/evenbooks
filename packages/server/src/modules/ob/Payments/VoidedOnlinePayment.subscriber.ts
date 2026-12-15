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
 * Adds `reason` to an earlier review reason (`earlier; reason`), unless it is already there. Over
 * 100 characters the oldest text is dropped at a word boundary, so the newest reason stays whole.
 */
export function appendReviewReason(
  earlier: string | null | undefined,
  reason: string,
): string {
  if (earlier && earlier.includes(reason)) return earlier;
  const full = earlier ? `${earlier}; ${reason}` : reason;
  if (full.length <= REVIEW_REASON_MAX) return full;
  const start = full.length - REVIEW_REASON_MAX;
  let tail = full.slice(start);
  if (full[start - 1] !== ' ') {
    const space = tail.indexOf(' ');
    tail = space >= 0 ? tail.slice(space + 1) : tail;
  }
  return tail.replace(/^[;\s]+/, '');
}

/**
 * Evenbooks: voiding a Payment Received that was paid online reverses the GL (A1), but the money
 * is still at the provider. The online payment is flagged for review so someone refunds it at the
 * provider or resolves the flag; Evenbooks never refunds on its own here. Only a void made by a
 * provider refund (RefundSettlement passes `cause: 'provider_refund'`) is not flagged: that money
 * already went back. A manual void while an app refund is `refunding` is flagged too; if that
 * refund is later released, PaymentRefundService keeps the flag.
 */
@Injectable()
export class VoidedOnlinePaymentSubscriber {
  constructor(private readonly auditLog: AuditLogService) {}

  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onDocumentVoided({
    descriptor,
    documentId,
    trx,
    cause,
  }: Pick<ObDocumentVoidedPayload, 'documentId' | 'trx' | 'cause'> & {
    descriptor: { type: string };
  }) {
    if (descriptor?.type !== 'PaymentReceive') return;
    if (cause === 'provider_refund') return;
    let intents: Record<string, any>[];
    try {
      intents = await trx('ob_payment_intents')
        .where({ payment_received_id: documentId })
        .whereIn('status', ['succeeded', 'refunding'])
        .select('id', 'needs_review', 'review_reason');
    } catch (e) {
      if (isMissingTableError(e)) return;
      throw e;
    }
    for (const intent of intents) {
      const reviewReason = appendReviewReason(
        intent.needs_review ? intent.review_reason : null,
        PAYMENT_VOIDED_REVIEW_REASON,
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
