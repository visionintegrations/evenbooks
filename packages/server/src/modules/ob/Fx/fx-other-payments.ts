import { Knex } from 'knex';
import { isHomeRate } from './fx-money';
import { WithOtherPaid } from './fx-settlement';

const SOURCES = {
  receive: {
    table: 'payment_receives_entries',
    paymentColumn: 'payment_receive_id',
    docColumn: 'invoice_id',
    doc: 'invoice',
    docId: 'invoiceId',
  },
  pay: {
    table: 'bills_payments_entries',
    paymentColumn: 'bill_payment_id',
    docColumn: 'bill_id',
    doc: 'bill',
    docId: 'billId',
  },
} as const;

/**
 * Evenbooks M8-FX R3: for a foreign payment, records on each entry the
 * amounts the other payments applied to the same invoice or bill
 * (`obOtherPaidAmounts`), so the GL can tell the final payment and give it
 * the remaining home balance. Home-currency payments are left as they are.
 */
export const attachOtherDocPayments = async (
  knex: Knex | Knex.Transaction,
  kind: keyof typeof SOURCES,
  payment: {
    id: number;
    exchangeRate: number;
    entries?: Array<WithOtherPaid & Record<string, any>>;
  },
): Promise<void> => {
  const source = SOURCES[kind];
  const entries = payment?.entries ?? [];
  const foreign =
    !isHomeRate(payment?.exchangeRate) ||
    entries.some((e) => !isHomeRate(e[source.doc]?.exchangeRate));
  if (!foreign || entries.length === 0) return;

  const docIds = [...new Set(entries.map((e) => e[source.docId]))];
  const rows: Array<{ docId: number; amount: string | number }> = await knex(
    source.table,
  )
    .whereIn(source.docColumn, docIds)
    .whereNot(source.paymentColumn, payment.id)
    .select(`${source.docColumn} as docId`, 'payment_amount as amount');

  for (const entry of entries) {
    entry.obOtherPaidAmounts = rows
      .filter((r) => r.docId === entry[source.docId])
      .map((r) => Number(r.amount));
  }
};
