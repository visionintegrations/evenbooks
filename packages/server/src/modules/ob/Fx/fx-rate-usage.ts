import { Knex } from 'knex';

/**
 * Evenbooks M8-FX: documents and ledger rows that carry a currency, a date
 * and an exchange rate. A stored rate is "in use" when one of them, in that
 * currency, is dated inside the rate's window and carries the rate's value.
 */
export const RATE_USERS: Array<{ table: string; dateColumn: string }> = [
  { table: 'sales_invoices', dateColumn: 'invoice_date' },
  { table: 'sales_estimates', dateColumn: 'estimate_date' },
  { table: 'sales_receipts', dateColumn: 'receipt_date' },
  { table: 'payment_receives', dateColumn: 'payment_date' },
  { table: 'credit_notes', dateColumn: 'credit_note_date' },
  { table: 'ob_purchase_orders', dateColumn: 'po_date' },
  { table: 'bills', dateColumn: 'bill_date' },
  { table: 'bills_payments', dateColumn: 'payment_date' },
  { table: 'vendor_credits', dateColumn: 'vendor_credit_date' },
  { table: 'expenses_transactions', dateColumn: 'payment_date' },
  { table: 'manual_journals', dateColumn: 'date' },
  { table: 'cashflow_transactions', dateColumn: 'date' },
  { table: 'accounts_transactions', dateColumn: 'date' },
];

export interface RateWindow {
  currencyCode: string;
  /** Canonical rate string, e.g. "1.100000000". */
  rate: string;
  /** The rate's own date (inclusive). */
  from: string;
  /** The next stored rate's date for the currency (exclusive); null = open-ended. */
  to: string | null;
}

/**
 * The first document or ledger row that uses a stored rate: dated in
 * [from, to), in that currency, carrying that rate. Null when unused.
 */
export const findRateUse = async (
  knex: Knex | Knex.Transaction,
  window: RateWindow,
): Promise<{ table: string; id: number } | null> => {
  for (const { table, dateColumn } of RATE_USERS) {
    if (!(await knex.schema.hasTable(table))) continue;
    const q = knex(table)
      .where('currency_code', window.currencyCode)
      .where('exchange_rate', window.rate)
      .where(dateColumn, '>=', window.from);
    if (window.to) q.where(dateColumn, '<', window.to);
    const row = await q.first('id');
    if (row) return { table, id: row.id };
  }
  return null;
};
