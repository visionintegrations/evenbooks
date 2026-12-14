import type { Knex } from 'knex';

/**
 * Evenbooks M3: the internal memo of an estimate. Kept out of `sales_estimates.note` and
 * `terms_conditions`, which the engine prints on the PDF and the public acceptance page.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_estimate_memos', (table) => {
    table.increments();
    table.integer('estimate_id').unsigned().notNullable().unique();
    table.text('memo').nullable();
    table.timestamps();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_estimate_memos');
}
