/**
 * Evenbooks system admin (system DB). `ob_tenant_suspensions`: one row per suspended company, with
 * who suspended it, when and why. No row means the company is not suspended; reactivating removes
 * the row, and `ob_system_audit` keeps the history.
 *
 * Additive and idempotent: a re-run on a DB where it already ran is a no-op. MySQL commits each
 * step on its own, so every step is checked for itself: a re-run adds what a stopped run left out.
 */
// The knex name mapper upper-cases table names but not the argument of hasTable, and the lookup is
// case-sensitive on some servers, so look for both.
const hasTable = async (knex, name) =>
  (await knex.schema.hasTable(name)) ||
  (await knex.schema.hasTable(name.toUpperCase()));

const TABLE = 'ob_tenant_suspensions';

const exists = async (knex, sql) => {
  const [rows] = await knex.raw(
    `SELECT COUNT(*) AS n FROM ${sql} AND table_schema = DATABASE() AND LOWER(table_name) = ?`,
    [TABLE],
  );
  return Number(rows[0].n ?? rows[0].N) > 0;
};

// One company has one row: unique on tenant_id alone, whatever its name.
const hasUnique = (knex) =>
  exists(
    knex,
    `(SELECT table_schema, table_name FROM information_schema.statistics
      WHERE table_schema = DATABASE()
      GROUP BY table_schema, table_name, index_name
      HAVING MAX(non_unique) = 0 AND COUNT(*) = 1
        AND MAX(LOWER(column_name)) = 'tenant_id') AS i WHERE 1 = 1`,
  );

const hasForeignKey = (knex) =>
  exists(
    knex,
    `information_schema.key_column_usage WHERE LOWER(column_name) = 'tenant_id'
      AND LOWER(referenced_table_name) = 'tenants'`,
  );

exports.up = async (knex) => {
  if (!(await hasTable(knex, TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.increments();
      table.bigInteger('tenant_id').unsigned().notNullable();
      table.integer('suspended_by').unsigned().notNullable();
      table.dateTime('suspended_at').notNullable();
      table.string('reason', 255).notNullable();
    });
  }
  if (!(await hasUnique(knex))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.unique(['tenant_id'], {
        indexName: 'ob_tenant_suspensions_tenant',
      });
    });
  }
  if (!(await hasForeignKey(knex))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table
        .foreign('tenant_id')
        .references('id')
        .inTable('tenants')
        .onDelete('CASCADE');
    });
  }
};

exports.down = (knex) => knex.schema.dropTableIfExists('ob_tenant_suspensions');
