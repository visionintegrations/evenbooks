import type { Knex } from 'knex';

/**
 * Evenbooks M8-FX: widen every document exchange rate from DECIMAL(13,9) to
 * DECIMAL(19,9), so home currencies with large rates (IDR, VND) fit. Additive:
 * the column names, nullability, UNSIGNED flag, default and comment stay as
 * they were. Same scale (9), wider precision, so no stored value changes.
 */
const COLUMNS: Array<{ table: string; column: string }> = [
  { table: 'sales_invoices', column: 'exchange_rate' },
  { table: 'sales_estimates', column: 'exchange_rate' },
  { table: 'sales_receipts', column: 'exchange_rate' },
  { table: 'payment_receives', column: 'exchange_rate' },
  { table: 'bills', column: 'exchange_rate' },
  { table: 'bills_payments', column: 'exchange_rate' },
  { table: 'credit_notes', column: 'exchange_rate' },
  { table: 'vendor_credits', column: 'exchange_rate' },
  { table: 'accounts_transactions', column: 'exchange_rate' },
  { table: 'manual_journals', column: 'exchange_rate' },
  { table: 'cashflow_transactions', column: 'exchange_rate' },
  { table: 'expenses_transactions', column: 'exchange_rate' },
  { table: 'refund_credit_note_transactions', column: 'exchange_rate' },
  { table: 'refund_vendor_credit_transactions', column: 'exchange_rate' },
  { table: 'bill_located_costs', column: 'exchange_rate' },
  { table: 'contacts', column: 'opening_balance_exchange_rate' },
  { table: 'recurring_invoices', column: 'exchange_rate' },
  { table: 'recurring_journals', column: 'exchange_rate' },
  { table: 'ob_purchase_orders', column: 'exchange_rate' },
];

const modify = async (knex: Knex, precision: number) => {
  for (const { table, column } of COLUMNS) {
    if (!(await knex.schema.hasColumn(table, column))) continue;
    const [rows] = await knex.raw(
      `SELECT IS_NULLABLE AS nullable, COLUMN_DEFAULT AS dflt,
              COLUMN_TYPE AS type, COLUMN_COMMENT AS comment
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND UPPER(TABLE_NAME) = UPPER(?) AND UPPER(COLUMN_NAME) = UPPER(?)`,
      // The engine maps identifiers to UPPER_SNAKE (SALES_INVOICES); bound
      // values are not mapped, so compare case-insensitively. Otherwise no row
      // matches and the column would lose NOT NULL, its default and comment.
      [table, column],
    );
    const info = rows?.[0] ?? {};
    const nullable = info.nullable === 'NO' ? 'NOT NULL' : 'NULL';
    const dflt =
      info.dflt === null || info.dflt === undefined || info.dflt === 'NULL'
        ? ''
        : ` DEFAULT ${knex.raw('?', [String(info.dflt).replace(/^'|'$/g, '')]).toQuery()}`;
    const unsigned = /unsigned/i.test(String(info.type ?? ''))
      ? ' UNSIGNED'
      : '';
    const comment = info.comment
      ? ` COMMENT ${knex.raw('?', [String(info.comment)]).toQuery()}`
      : '';
    await knex.raw(
      `ALTER TABLE ?? MODIFY ?? DECIMAL(${precision},9)${unsigned} ${nullable}${dflt}${comment}`,
      [table, column],
    );
  }
};

export async function up(knex: Knex): Promise<void> {
  await modify(knex, 19);
}

/** Narrowing back could truncate rates stored since; it is left as is. */
export async function down(): Promise<void> {}
