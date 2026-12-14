import type { Knex } from 'knex';

/**
 * Evenbooks M7.4d: custom report builder.
 * - `ob_report_groups`: folders for saved reports ("Add to group").
 * - `ob_saved_reports` gains `group_id`, `shared` (default true, so C3 rows keep
 *   their org-wide visibility) and `spec_version` (builder specs, report_type `custom`).
 * Report definitions never touch the ledger (AR1).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_report_groups', (table) => {
    table.increments();
    table.string('name', 100).notNullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamps();
    table.unique(['name'], { indexName: 'ob_report_groups_name_unique' });
  });
  await knex.schema.alterTable('ob_saved_reports', (table) => {
    table
      .integer('group_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('ob_report_groups')
      .onDelete('SET NULL');
    table.boolean('shared').notNullable().defaultTo(true);
    table.integer('spec_version').unsigned().nullable();
    table.index(['group_id'], 'ob_saved_reports_group_id_index');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ob_saved_reports', (table) => {
    table.dropForeign(['group_id']);
    table.dropIndex(['group_id'], 'ob_saved_reports_group_id_index');
    table.dropColumn('group_id');
    table.dropColumn('shared');
    table.dropColumn('spec_version');
  });
  await knex.schema.dropTableIfExists('ob_report_groups');
}
