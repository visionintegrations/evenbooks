/**
 * Evenbooks system admin (system DB). See docs/evenbooks/SYSTEM_ADMIN.md.
 *
 * `ob_system_settings`: settings of the whole installation, one row per name. No row means the
 * setting was never changed.
 * `ob_system_audit` also gets what a change was made to (`target`) and why a change was refused
 * (`refusal_code`), plus `reason` if it is missing.
 *
 * Additive and idempotent: a re-run on a DB where it already ran is a no-op.
 */
// The knex name mapper upper-cases table names but not the argument of hasTable, and the lookup is
// case-sensitive on some servers, so look for both.
const hasTable = async (knex, name) =>
  (await knex.schema.hasTable(name)) ||
  (await knex.schema.hasTable(name.toUpperCase()));

const AUDIT_COLUMNS = { target: 120, reason: 255, refusal_code: 60 };

exports.up = async (knex) => {
  if (!(await hasTable(knex, 'ob_system_settings'))) {
    await knex.schema.createTable('ob_system_settings', (table) => {
      table.increments();
      table.string('name', 60).notNullable();
      table.string('value', 255).notNullable();
      table.integer('updated_by').unsigned().nullable();
      table.dateTime('updated_at').notNullable();
      table.unique(['name'], { indexName: 'ob_system_settings_name' });
    });
  }
  for (const [column, length] of Object.entries(AUDIT_COLUMNS)) {
    if (!(await knex.schema.hasColumn('ob_system_audit', column))) {
      await knex.schema.alterTable('ob_system_audit', (table) => {
        table.string(column, length).nullable();
      });
    }
  }
};

// `reason` stays: it belongs to the migration that made the table.
exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('ob_system_settings');
  for (const column of ['target', 'refusal_code']) {
    if (await knex.schema.hasColumn('ob_system_audit', column)) {
      await knex.schema.alterTable('ob_system_audit', (table) => {
        table.dropColumn(column);
      });
    }
  }
};
