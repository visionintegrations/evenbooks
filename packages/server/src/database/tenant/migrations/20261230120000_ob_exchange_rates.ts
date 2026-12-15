import type { Knex } from 'knex';

/**
 * Evenbooks M8-FX: stored exchange rates. One rate per currency per date, in
 * home units per one foreign unit, kept to 9 decimals.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_exchange_rates', (table) => {
    table.increments();
    table.string('currency_code', 3).notNullable();
    table.date('date').notNullable();
    table.decimal('rate', 19, 9).notNullable();
    table.enum('source', ['manual', 'feed']).notNullable().defaultTo('manual');
    table.integer('user_id').unsigned().nullable();
    table.timestamps();
    table.unique(['currency_code', 'date']);
    table.index(['currency_code', 'date']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_exchange_rates');
}
