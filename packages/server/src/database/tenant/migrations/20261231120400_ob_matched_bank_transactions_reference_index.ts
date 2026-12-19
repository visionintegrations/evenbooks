import type { Knex } from 'knex';

const TABLE = 'matched_bank_transactions';
const INDEX = 'ob_matched_bank_transactions_reference_index';

/** Index names go through the tenant identifier mapper; MySQL compares them case-insensitively. */
const hasIndex = async (knex: Knex): Promise<boolean> => {
  const result: any = await knex.raw('SHOW INDEX FROM ??', [TABLE]);
  const rows = Array.isArray(result?.[0]) ? result[0] : result;
  return rows.some(
    (r: any) =>
      String(r?.Key_name ?? r?.keyName ?? r?.KEY_NAME ?? '').toUpperCase() ===
      INDEX.toUpperCase(),
  );
};

/**
 * Evenbooks C1: the matches of one record are looked up on every match, unmatch, edit, delete and void.
 * Re-run safe: the index is added only when it is missing.
 */
export async function up(knex: Knex): Promise<void> {
  if (await hasIndex(knex)) return;
  try {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(['reference_type', 'reference_id'], INDEX);
    });
  } catch (e: any) {
    // Another run added it first.
    if ((e?.nativeError?.code ?? e?.code) !== 'ER_DUP_KEYNAME') throw e;
  }
}

export async function down(knex: Knex): Promise<void> {
  if (!(await hasIndex(knex))) return;
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropIndex(['reference_type', 'reference_id'], INDEX);
  });
}
