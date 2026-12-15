import type { Knex } from 'knex';

/**
 * Evenbooks M8-FX R8: foreign-currency revaluation runs. Each run posts a
 * journal at `date` (ledger type `journal_type`, reference id = run id) and
 * its exact reverse at `reversal_date` (`reversal_type`). Voided, never deleted.
 * Re-run safe: skipped when the table already exists.
 */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable('ob_fx_revaluations')) return;
  await knex.schema.createTable('ob_fx_revaluations', (table) => {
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
    table.index(['date']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_fx_revaluations');
}
