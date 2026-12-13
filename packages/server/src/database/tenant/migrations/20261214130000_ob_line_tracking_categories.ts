import type { Knex } from 'knex';

/**
 * Evenbooks A2: Class and Location (tracking categories) on document lines.
 * The JSON holds `[{ categoryId, optionId }]` for one line; the GL builders
 * copy it to `account_transaction_tracking_categories` for reports.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('items_entries', (table) => {
    table.json('tracking_categories').nullable();
  });
  await knex.schema.alterTable('expense_transaction_categories', (table) => {
    table.json('tracking_categories').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('expense_transaction_categories', (table) => {
    table.dropColumn('tracking_categories');
  });
  await knex.schema.alterTable('items_entries', (table) => {
    table.dropColumn('tracking_categories');
  });
}
