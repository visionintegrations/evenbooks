import { PaymentReceived } from '@/modules/PaymentReceived/models/PaymentReceived';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { fromMilli, unappliedMilli } from './BankDeposits.utils';
import { refundDocumentTotals } from './RefundedPayments';

/**
 * Sets `unappliedAmount` on each listed payment: received, less applied to invoices, less
 * credit already refunded. The same figure as the customer credits endpoint.
 */
export async function attachUnappliedAmounts(
  paymentModel: TenantModelProxy<typeof PaymentReceived>,
  payments: PaymentReceived[],
): Promise<void> {
  if (!payments.length) return;
  const ids = payments.map((p) => p.id);
  const rows = await paymentModel()
    .query()
    .findByIds(ids)
    .withGraphFetched('entries');
  const refunded = await refundDocumentTotals(paymentModel().knex(), ids);
  const unapplied = new Map(
    rows.map((p) => [
      p.id,
      unappliedMilli(p) - (refunded.get(p.id)?.credit ?? 0),
    ]),
  );
  for (const payment of payments) {
    Object.assign(payment, {
      unappliedAmount: fromMilli(Math.max(0, unapplied.get(payment.id) ?? 0)),
    });
  }
}
