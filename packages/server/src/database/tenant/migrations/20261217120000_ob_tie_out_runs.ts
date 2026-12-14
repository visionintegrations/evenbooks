import type { Knex } from 'knex';

/**
 * Evenbooks M3: saved tie-out runs (parsed QuickBooks report lines + manual mappings). Not accounting data:
 * no ledger table is touched. See docs/evenbooks/design/m3-tie-out.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_tie_out_runs', (table) => {
    table.increments();
    table.string('report', 20).notNullable().index();
    table.date('from_date').nullable();
    table.date('to_date').notNullable();
    table.string('basis', 10).notNullable().defaultTo('accrual');
    table.string('source', 100).notNullable();
    table.string('file_name', 255).nullable();
    table.string('file_sha256', 64).nullable();
    table.json('qbo_lines').notNullable();
    table.json('manual_mappings').nullable();
    table.json('result_summary').nullable();
    table.boolean('ties').notNullable().defaultTo(false);
    table.integer('created_by').unsigned().nullable();
    table.timestamps();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_tie_out_runs');
}
