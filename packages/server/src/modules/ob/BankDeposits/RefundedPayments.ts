import { Knex } from 'knex';
import { isMissingTableError } from '@/modules/ob/Customers/ObCustomers.subscriber';
import { toMilli } from './BankDeposits.utils';

/**
 * Evenbooks M7d: confirmed online refund documents per Payment Received (milli-units), read from
 * `ob_payment_refunds` (owned by the Payments module; read here as a table to avoid a module cycle).
 * - `amount`: refunded out of the payment's deposit account (optionally only `accountId`), so an
 *   Undeposited Funds item is the payment net of its refunds.
 * - `credit`: the part that came out of the payment's unapplied customer credit.
 */
export async function refundDocumentTotals(
  db: Knex | Knex.Transaction,
  paymentIds: number[],
  accountId?: number,
): Promise<Map<number, { amount: number; credit: number }>> {
  const totals = new Map<number, { amount: number; credit: number }>();
  if (!paymentIds.length) return totals;
  let rows: any[];
  try {
    const q = db('ob_payment_refunds')
      .whereIn('payment_received_id', paymentIds)
      .where({ kind: 'document', status: 'succeeded' })
      .select(
        'payment_received_id',
        'amount',
        'credit_part',
        'deposit_account_id',
      );
    if (accountId) q.where('deposit_account_id', accountId);
    rows = await q;
  } catch (e) {
    if (isMissingTableError(e)) return totals;
    throw e;
  }
  for (const r of rows) {
    const id = Number(r.paymentReceivedId ?? r.payment_received_id);
    const t = totals.get(id) ?? { amount: 0, credit: 0 };
    t.amount += toMilli(r.amount);
    t.credit += toMilli(r.creditPart ?? r.credit_part);
    totals.set(id, t);
  }
  return totals;
}
