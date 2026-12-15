import type { Knex } from 'knex';

/**
 * Evenbooks M8-FX: repair the exchange rate columns that
 * 20261230120200_widen_exchange_rate_columns damaged.
 *
 * That migration read each column's definition from information_schema with
 * the lowercase table name. Tenant knex maps identifiers to UPPER_SNAKE and
 * table names are case-sensitive, so it found nothing and re-declared every
 * column as `DECIMAL(19,9) NULL` with no default. Upstream columns were
 * already nullable without a default and lost nothing. The tables below lost
 * their NOT NULL and/or DEFAULT 1.
 *
 * The list holds every table whose creating migration gave an exchange rate
 * column NOT NULL or a default (FxRateColumnDefaults.spec.ts re-derives it
 * from the migration files, so a missed table fails the spec). Each entry is
 * the original definition, widened to DECIMAL(19,9). None was UNSIGNED or had
 * a comment.
 *
 * Per table, at run time:
 * 1. Skip it when the table or column is missing (checked through `??`, so
 *    the identifier mapper resolves the real table name).
 * 2. Rows with a NULL rate: a home-currency row (currency code empty or equal
 *    to the base currency) gets 1. A NULL rate on a foreign-currency row can't
 *    be guessed, so the migration stops with an error naming the table and
 *    the row count, and changes nothing on that table.
 * 3. MODIFY the column back to its original definition, only when its current
 *    definition differs. Re-running is a no-op.
 */
export const RATE_COLUMNS: ReadonlyArray<{
  table: string;
  column: string;
  notNullable: boolean;
  /** The creating migration. */
  source: string;
}> = [
  {
    table: 'recurring_invoices',
    column: 'exchange_rate',
    notNullable: false,
    source: '20261105120000_create_recurring_invoices_table',
  },
  {
    table: 'recurring_journals',
    column: 'exchange_rate',
    notNullable: false,
    source: '20261106120000_create_recurring_journals_table',
  },
  {
    table: 'ob_purchase_orders',
    column: 'exchange_rate',
    notNullable: true,
    source: '20261222120000_ob_purchase_orders',
  },
];

const NO_SUCH_TABLE = 1146;

/** Reads a key from a row whatever case mapping it went through. */
const pick = (row: Record<string, unknown>, key: string): unknown => {
  const want = key.toLowerCase().replace(/_/g, '');
  const hit = Object.keys(row).find(
    (k) => k.toLowerCase().replace(/_/g, '') === want,
  );
  return hit === undefined ? undefined : row[hit];
};

/** The column's current definition, or null when the table or column is missing. */
const describeColumn = async (
  knex: Knex,
  table: string,
  column: string,
): Promise<Record<string, unknown> | null> => {
  let result: any;
  try {
    result = await knex.raw('SHOW FULL COLUMNS FROM ??', [table]);
  } catch (error: any) {
    if (error?.errno === NO_SUCH_TABLE || error?.code === 'ER_NO_SUCH_TABLE') {
      return null;
    }
    throw error;
  }
  const rows: Array<Record<string, unknown>> = Array.isArray(result?.[0])
    ? result[0]
    : (result ?? []);
  return (
    rows.find((r) => String(pick(r, 'Field') ?? '').toLowerCase() === column) ??
    null
  );
};

/** MariaDB may quote the default ('1.000000000'). */
const isOne = (value: unknown) =>
  value !== null &&
  value !== undefined &&
  Number(String(value).replace(/^'|'$/g, '')) === 1;

const isCorrect = (info: Record<string, unknown>, notNullable: boolean) =>
  /^decimal\(19,\s*9\)$/i.test(String(pick(info, 'Type') ?? '').trim()) &&
  String(pick(info, 'Null')).toUpperCase() === (notNullable ? 'NO' : 'YES') &&
  isOne(pick(info, 'Default'));

/**
 * The base currency, from the accounts seeded at sign-up: they are created in
 * the base currency and follow it when it changes. Null when unknown.
 */
const baseCurrency = async (knex: Knex): Promise<string | null> => {
  const rows: Array<Record<string, unknown>> = await knex('accounts')
    .whereNotNull('seeded_at')
    .distinct('currency_code');
  const codes = rows
    .map((r) => String(pick(r, 'currency_code') ?? '').trim())
    .filter(Boolean);
  return codes.length === 1 ? codes[0].toUpperCase() : null;
};

const fillHomeRates = async (
  knex: Knex,
  table: string,
  column: string,
  base: () => Promise<string | null>,
) => {
  const rows: Array<Record<string, unknown>> = await knex(table)
    .whereNull(column)
    .select('id', 'currency_code');
  if (rows.length === 0) return;
  const codes = rows.map((r) =>
    String(pick(r, 'currency_code') ?? '')
      .trim()
      .toUpperCase(),
  );
  const home = codes.some(Boolean) ? await base() : null;
  const foreign = codes.filter((c) => c && c !== home).length;
  if (foreign > 0) {
    throw new Error(
      `${table}.${column}: ${foreign} row(s) in a foreign currency have no ` +
        `exchange rate${home ? '' : ' (base currency unknown)'}. Set their ` +
        'rates by hand, then run the migration again.',
    );
  }
  await knex(table)
    .whereNull(column)
    .update({ [column]: 1 });
};

export async function up(knex: Knex): Promise<void> {
  let cached: Promise<string | null> | undefined;
  const base = () => (cached ??= baseCurrency(knex));
  for (const { table, column, notNullable } of RATE_COLUMNS) {
    const info = await describeColumn(knex, table, column);
    if (!info) continue;
    await fillHomeRates(knex, table, column, base);
    if (isCorrect(info, notNullable)) continue;
    const comment = pick(info, 'Comment')
      ? ` COMMENT ${knex.raw('?', [String(pick(info, 'Comment'))]).toQuery()}`
      : '';
    await knex.raw(
      `ALTER TABLE ?? MODIFY ?? DECIMAL(19,9) ${notNullable ? 'NOT NULL' : 'NULL'} DEFAULT 1${comment}`,
      [table, column],
    );
  }
}

/**
 * No-op on purpose. The state before this migration was a defect (lost
 * NOT NULL/DEFAULT 1), not a definition anyone relies on, and the rows it
 * filled with 1 can't be told apart afterwards to put NULL back.
 */
export async function down(): Promise<void> {}
