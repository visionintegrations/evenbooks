import type { Knex } from 'knex';

/**
 * Evenbooks M7.4c: budget settings (interval, subdivision, fiscal year) and
 * monthly budget lines per account and subdivision (class, location or
 * customer). The upstream `budget_entries` row of a budget/account/month is
 * kept equal to the sum of its lines (AR5). Budgets never post to the ledger.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_budget_settings', (table) => {
    table.increments();
    table
      .integer('budget_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('budgets')
      .onDelete('CASCADE');
    table.enu('interval', ['month', 'quarter', 'year']).notNullable();
    table
      .enu('subdivide_by', ['none', 'class', 'location', 'customer'])
      .notNullable()
      .defaultTo('none');
    table.integer('fiscal_year').notNullable();
    table.timestamps();
    table.unique(['budget_id'], {
      indexName: 'ob_budget_settings_budget_unique',
    });
  });

  await knex.schema.createTable('ob_budget_lines', (table) => {
    table.increments();
    table
      .integer('budget_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('budgets')
      .onDelete('CASCADE');
    table
      .integer('account_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('accounts');
    table.date('month').notNullable();
    // 0 = not subdivided (MySQL unique keys treat NULLs as distinct).
    table.integer('subdivision_id').unsigned().notNullable().defaultTo(0);
    table.decimal('amount', 13, 3).notNullable();
    table.timestamps();
    table.unique(['budget_id', 'account_id', 'month', 'subdivision_id'], {
      indexName: 'ob_budget_lines_cell_unique',
    });
    table.index(['budget_id', 'subdivision_id'], 'ob_budget_lines_subdivision');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_budget_lines');
  await knex.schema.dropTableIfExists('ob_budget_settings');
}
