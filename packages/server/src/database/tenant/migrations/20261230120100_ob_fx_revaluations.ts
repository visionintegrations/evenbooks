import type { Knex } from 'knex';

const TABLE = 'ob_fx_revaluations';
/** Knex's default name for table.index(['date']), as earlier runs created it. */
const DATE_INDEX = 'ob_fx_revaluations_date_index';

const hasIndex = async (knex: Knex, name: string): Promise<boolean> => {
  const result: any = await knex.raw(
    `SHOW INDEX FROM \`${TABLE}\` WHERE Key_name = ?`,
    [name],
  );
  const rows = Array.isArray(result) ? result[0] : result;
  return Array.isArray(rows) && rows.length > 0;
};

/**
 * Evenbooks M8-FX R8: foreign-currency revaluation runs. Each run posts a
 * journal at `date` (ledger type `journal_type`, reference id = run id) and
 * its exact reverse at `reversal_date` (`reversal_type`). Voided, never deleted.
 * Re-run safe: the table and its `date` index are each created only when missing.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) {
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
  if (!(await hasIndex(knex, DATE_INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(['date'], DATE_INDEX);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE);
}
