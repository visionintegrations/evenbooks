import type { Knex } from 'knex';

/**
 * Evenbooks C3: saved report customisations ("Custom reports" in the report centre).
 * One row per saved report; `options` holds the web customisation (period, basis, columns, filters, header/footer).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_saved_reports', (table) => {
    table.increments();
    table.string('name', 100).notNullable();
    table.string('report_type', 60).notNullable();
    table.json('options').nullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamps();
    table.unique(['name'], { indexName: 'ob_saved_reports_name_unique' });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_saved_reports');
}
