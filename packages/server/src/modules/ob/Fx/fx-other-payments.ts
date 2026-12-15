import { Knex } from 'knex';
import { isHomeRate } from './fx-money';
import { toIsoDate } from './fx-dates';
import { FxCredit, WithOtherPaid } from './fx-settlement';

export const FX_SETTLEMENT_SOURCES = {
  receive: {
    table: 'payment_receives_entries',
    paymentsTable: 'payment_receives',
    paymentColumn: 'payment_receive_id',
    docTable: 'sales_invoices',
    docColumn: 'invoice_id',
    doc: 'invoice',
    docId: 'invoiceId',
    creditsApplied: 'credit_note_applied_invoice',
    creditColumn: 'credit_note_id',
    creditsTable: 'credit_notes',
    writeOffs: true,
  },
  pay: {
    table: 'bills_payments_entries',
    paymentsTable: 'bills_payments',
    paymentColumn: 'bill_payment_id',
    docTable: 'bills',
    docColumn: 'bill_id',
    doc: 'bill',
    docId: 'billId',
    creditsApplied: 'vendor_credit_applied_bill',
    creditColumn: 'vendor_credit_id',
    creditsTable: 'vendor_credits',
    writeOffs: false,
  },
} as const;

export type FxSettlementKind = keyof typeof FX_SETTLEMENT_SOURCES;

/** (date, id) order of payments: the last one applies the final-payment rule. */
const isAfter = (
  a: { date: string | null; id: number },
  b: { date: string | null; id: number },
) =>
  (a.date ?? '') > (b.date ?? '') ||
  ((a.date ?? '') === (b.date ?? '') && a.id > b.id);

/**
 * Evenbooks M8-FX R3: for a foreign payment, records on each entry what else
 * settles the same invoice or bill, so the GL can tell the final payment and
 * give it the remaining home balance:
 * - obOtherPaidAmounts: the other payments' amounts, or undefined when a
 *   later payment (by date, then id) exists: only the last payment is final.
 * - obOtherCredits: applied credit notes / vendor credits (at their rate)
 *   and the invoice write-off (at the invoice rate).
 * Home-currency payments are left as they are.
 */
export const attachOtherDocPayments = async (
  knex: Knex | Knex.Transaction,
  kind: FxSettlementKind,
  payment: {
    id: number;
    exchangeRate: number;
    paymentDate?: unknown;
    entries?: Array<WithOtherPaid & Record<string, any>>;
  },
): Promise<void> => {
  const source = FX_SETTLEMENT_SOURCES[kind];
  const entries = payment?.entries ?? [];
  const foreign =
    !isHomeRate(payment?.exchangeRate) ||
    entries.some((e) => !isHomeRate(e[source.doc]?.exchangeRate));
  if (!foreign || entries.length === 0) return;

  const docIds = [...new Set(entries.map((e) => e[source.docId]))];
  const rows: Array<{
    docId: number;
    paymentId: number;
    amount: string | number;
  }> = await knex(source.table)
    .whereIn(source.docColumn, docIds)
    .whereNot(source.paymentColumn, payment.id)
    .select(
      `${source.docColumn} as docId`,
      `${source.paymentColumn} as paymentId`,
      'payment_amount as amount',
    );
  const paymentIds = [...new Set(rows.map((r) => r.paymentId))];
  const dates = new Map<number, string | null>();
  if (paymentIds.length) {
    const list: Array<{ id: number; date: unknown }> = await knex(
      source.paymentsTable,
    )
      .whereIn('id', paymentIds)
      .select('id', 'payment_date as date');
    for (const p of list) dates.set(p.id, toIsoDate(p.date));
  }
  const self = {
    id: payment.id,
    date: toIsoDate(payment.paymentDate ?? null),
  };

  const applied: Array<{
    docId: number;
    creditId: number;
    amount: string | number;
  }> = await knex(source.creditsApplied)
    .whereIn(source.docColumn, docIds)
    .select(
      `${source.docColumn} as docId`,
      `${source.creditColumn} as creditId`,
      'amount',
    );
  const creditRates = new Map<number, number>();
  const creditIds = [...new Set(applied.map((a) => a.creditId))];
  if (creditIds.length) {
    const list: Array<{ id: number; rate: unknown }> = await knex(
      source.creditsTable,
    )
      .whereIn('id', creditIds)
      .select('id', 'exchange_rate as rate');
    for (const c of list) creditRates.set(c.id, Number(c.rate) || 1);
  }
  const writeOffs: Array<{ id: number; amount: unknown; rate: unknown }> =
    source.writeOffs
      ? await knex(source.docTable)
          .whereIn('id', docIds)
          .select('id', 'writtenoff_amount as amount', 'exchange_rate as rate')
      : [];

  for (const entry of entries) {
    const docId = entry[source.docId];
    const others = rows.filter((r) => r.docId === docId);
    const laterExists = others.some((r) =>
      isAfter({ id: r.paymentId, date: dates.get(r.paymentId) ?? null }, self),
    );
    entry.obOtherPaidAmounts = laterExists
      ? undefined
      : others.map((r) => Number(r.amount));
    const credits: FxCredit[] = applied
      .filter((a) => a.docId === docId)
      .map((a) => ({
        amount: Number(a.amount),
        rate: creditRates.get(a.creditId) ?? 1,
      }));
    for (const w of writeOffs.filter((x) => x.id === docId)) {
      if (Number(w.amount) > 0) {
        credits.push({ amount: Number(w.amount), rate: Number(w.rate) || 1 });
      }
    }
    entry.obOtherCredits = credits;
  }
};

/**
 * The other payments on the given documents (for re-posting their GL after
 * a payment on the same document is created, edited or deleted). Only
 * documents with a foreign rate count.
 */
export const siblingPaymentIds = async (
  knex: Knex | Knex.Transaction,
  kind: FxSettlementKind,
  paymentId: number,
  docIds: number[],
): Promise<number[]> => {
  const source = FX_SETTLEMENT_SOURCES[kind];
  const ids = [...new Set(docIds.filter((id) => Number(id) > 0))];
  if (ids.length === 0) return [];
  const docs: Array<{ id: number; rate: unknown }> = await knex(source.docTable)
    .whereIn('id', ids)
    .select('id', 'exchange_rate as rate');
  const foreignDocs = docs.filter((d) => !isHomeRate(d.rate)).map((d) => d.id);
  if (foreignDocs.length === 0) return [];
  const rows: Array<{ paymentId: number }> = await knex(source.table)
    .whereIn(source.docColumn, foreignDocs)
    .whereNot(source.paymentColumn, paymentId)
    .select(`${source.paymentColumn} as paymentId`);
  return [...new Set(rows.map((r) => r.paymentId))].sort((a, b) => a - b);
};
