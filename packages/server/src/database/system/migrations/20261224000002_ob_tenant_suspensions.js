/**
 * Evenbooks system admin (system DB). `ob_tenant_suspensions`: one row per suspended company, with
 * who suspended it, when and why. No row means the company is not suspended; reactivating removes
 * the row, and `ob_system_audit` keeps the history.
 *
 * Additive and idempotent: a re-run on a DB where it already ran is a no-op.
 */
// The knex name mapper upper-cases table names but not the argument of hasTable, and the lookup is
// case-sensitive on some servers, so look for both.
const hasTable = async (knex, name) =>
  (await knex.schema.hasTable(name)) ||
  (await knex.schema.hasTable(name.toUpperCase()));

exports.up = async (knex) => {
  if (await hasTable(knex, 'ob_tenant_suspensions')) return;
  await knex.schema.createTable('ob_tenant_suspensions', (table) => {
    table.increments();
    table
      .bigInteger('tenant_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('tenants')
      .onDelete('CASCADE');
    table.integer('suspended_by').unsigned().notNullable();
    table.dateTime('suspended_at').notNullable();
    table.string('reason', 255).notNullable();
    table.unique(['tenant_id'], { indexName: 'ob_tenant_suspensions_tenant' });
  });
};

exports.down = (knex) => knex.schema.dropTableIfExists('ob_tenant_suspensions');
