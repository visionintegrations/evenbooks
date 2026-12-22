import type { Knex } from 'knex';

const TABLE = 'bank_reconciliation_transactions';
const COLUMNS = [
  'account_id',
  'reference_type',
  'reference_id',
  'transaction_index',
];
const UNIQUE_INDEX = 'bank_recon_tx_reference_unique';
const PLAIN_INDEX = 'bank_recon_tx_reference_index';

/** Index names go through the tenant identifier mapper; MySQL compares them case-insensitively. */
const hasIndex = async (knex: Knex, name: string): Promise<boolean> => {
  const result: any = await knex.raw('SHOW INDEX FROM ??', [TABLE]);
  const rows = Array.isArray(result?.[0]) ? result[0] : result;
  return rows.some(
    (r: any) =>
      String(r?.Key_name ?? r?.keyName ?? r?.KEY_NAME ?? '').toUpperCase() ===
      name.toUpperCase(),
  );
};

/**
 * A voided document and its reversal have the same reference and line index, and one reconciliation
 * can hold both. The unique index on `account_transaction_id` still stops a ledger row from being
 * reconciled twice. Safe to run again.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) return;
  if (!(await hasIndex(knex, PLAIN_INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(COLUMNS, PLAIN_INDEX);
    });
  }
  if (await hasIndex(knex, UNIQUE_INDEX)) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.dropUnique(COLUMNS, UNIQUE_INDEX);
    });
  }
}

/**
 * Fails with a duplicate entry error, and changes nothing, when a finished reconciliation holds a
 * voided pair: undo that reconciliation first. Its links are never deleted here.
 */
export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) return;
  if (!(await hasIndex(knex, UNIQUE_INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.unique(COLUMNS, { indexName: UNIQUE_INDEX });
    });
  }
  if (await hasIndex(knex, PLAIN_INDEX)) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.dropIndex(COLUMNS, PLAIN_INDEX);
    });
  }
}
