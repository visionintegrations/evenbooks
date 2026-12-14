import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  IPaymentReceivedDeletingPayload,
  IPaymentReceivedEditingPayload,
} from '@/modules/PaymentReceived/types/PaymentReceived.types';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';

export const PAYMENT_HAS_REFUNDS = 'PAYMENT_HAS_REFUNDS';
export const PAYMENT_HAS_REFUNDS_MESSAGE =
  'This payment has refunds recorded against it.';

/** A live refund document of the payment (M7d: `kind = 'document'`, confirmed). */
export async function hasRefundDocument(
  trx: Knex | Knex.Transaction,
  paymentReceivedId: number,
): Promise<boolean> {
  try {
    const row = await trx('ob_payment_refunds')
      .where({
        payment_received_id: paymentReceivedId,
        kind: 'document',
        status: 'succeeded',
      })
      .first('id');
    return !!row;
  } catch (e) {
    if (isMissingTableError(e)) return false;
    throw e;
  }
}

/**
 * Evenbooks M7d (D7): a Payment Received with a refund document cannot be edited or deleted: the
 * refund's credit and invoice parts were computed from it. Same shape as A5's deposit guard.
 * (A1 void is refused by the void registry's `dependantRows`.)
 */
@Injectable()
export class RefundedPaymentGuardSubscriber {
  private refuse(): never {
    throw new ServiceError(PAYMENT_HAS_REFUNDS, PAYMENT_HAS_REFUNDS_MESSAGE);
  }

  @OnEvent(events.paymentReceive.onEditing, { suppressErrors: false })
  async guardEditing({
    oldPaymentReceive,
    trx,
  }: IPaymentReceivedEditingPayload) {
    if (await hasRefundDocument(trx, oldPaymentReceive.id)) this.refuse();
  }

  @OnEvent(events.paymentReceive.onDeleting, { suppressErrors: false })
  async guardDeleting({
    oldPaymentReceive,
    trx,
  }: IPaymentReceivedDeletingPayload) {
    if (await hasRefundDocument(trx, oldPaymentReceive.id)) this.refuse();
  }
}
