import type { Knex } from 'knex';

const TABLE = 'ob_fx_revaluations';
/** Knex's default name for table.index(['date']), as earlier runs created it. */
const DATE_INDEX = 'ob_fx_revaluations_date_index';

/** MySQL error code of a knex/mysql2 error. */
const errorCode = (e: any): string | undefined =>
  e?.nativeError?.code ?? e?.code;

/**
 * Whether the table exists. Not knex.schema.hasTable(): its information_schema
 * binding skips the engine's UPPER_SNAKE identifier mapper, so it is always
 * false on case-sensitive MySQL. `??` goes through the same mapper as the
 * schema builder, so the name is never hand-written.
 */
const tableExists = async (knex: Knex): Promise<boolean> => {
  try {
    await knex.raw('SELECT 1 FROM ?? LIMIT 0', [TABLE]);
    return true;
  } catch (e) {
    if (errorCode(e) === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
};

/** Index names are mapped too (OB_FX_..._INDEX); MySQL compares them case-insensitively. */
const hasIndex = async (knex: Knex, name: string): Promise<boolean> => {
  const result: any = await knex.raw('SHOW INDEX FROM ??', [TABLE]);
  const rows = Array.isArray(result?.[0]) ? result[0] : result;
  const target = name.toUpperCase();
  return (
    Array.isArray(rows) &&
    rows.some(
      (r: any) =>
        String(r?.Key_name ?? r?.keyName ?? r?.KEY_NAME ?? '').toUpperCase() ===
        target,
    )
  );
};

/** Adds an index unless another run added it first (ER_DUP_KEYNAME). */
const addIndex = async (
  knex: Knex,
  name: string,
  build: (table: Knex.AlterTableBuilder) => void,
): Promise<void> => {
  if (await hasIndex(knex, name)) return;
  try {
    await knex.schema.alterTable(TABLE, build);
  } catch (e) {
    if (errorCode(e) !== 'ER_DUP_KEYNAME') throw e;
  }
};

/**
 * Evenbooks M8-FX R8: foreign-currency revaluation runs. Each run posts a
 * journal at `date` (ledger type `journal_type`, reference id = run id) and
 * its exact reverse at `reversal_date` (`reversal_type`). Voided, never deleted.
 * Re-run safe: the table and its `date` index are each created only when missing.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await tableExists(knex))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.increments();
      table.date('date').notNullable();
      table.date('reversal_date').notNullable();
      table.string('journal_type', 40).notNullable();
      table.string('reversal_type', 40).notNullable();
      table.decimal('gain_loss', 19, 3).notNullable().defaultTo(0);
      // { "EUR": "1.250000000" } and the per-item computation (JSON).
      table.text('rates').notNullable();
      table.text('lines', 'longtext').nullable();
      table.integer('user_id').unsigned().nullable();
      table.datetime('voided_at').nullable();
      table.integer('voided_by').unsigned().nullable();
      table.timestamps();
    });
  }
  await addIndex(knex, DATE_INDEX, (table) => {
    table.index(['date'], DATE_INDEX);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
