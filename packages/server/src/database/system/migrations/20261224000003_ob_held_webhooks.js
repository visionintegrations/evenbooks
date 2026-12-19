/**
 * Evenbooks (system DB). `ob_held_webhooks`: verified provider events that wait until their company
 * is reactivated. Each row holds the few fields needed to apply the event later, never the body as
 * it was received, and is deleted once the event is applied.
 *
 * Additive and idempotent: a re-run on a DB where it already ran is a no-op. MySQL commits each
 * step on its own, so every step is checked for itself: a re-run adds what a stopped run left out.
 */
// The knex name mapper upper-cases table names but not the argument of hasTable, and the lookup is
// case-sensitive on some servers, so look for both.
const hasTable = async (knex, name) =>
  (await knex.schema.hasTable(name)) ||
  (await knex.schema.hasTable(name.toUpperCase()));

const TABLE = 'ob_held_webhooks';
const UNIQUE = 'ob_held_webhooks_event';
const INDEX = 'ob_held_webhooks_order';

const exists = async (knex, from, bindings) => {
  const [rows] = await knex.raw(
    `SELECT COUNT(*) AS n FROM information_schema.${from}
      AND table_schema = DATABASE() AND LOWER(table_name) = ?`,
    [...bindings, TABLE],
  );
  return Number(rows[0].n ?? rows[0].N) > 0;
};

const hasIndex = (knex, name) =>
  exists(knex, 'statistics WHERE LOWER(index_name) = ?', [name]);

const hasForeignKey = (knex) =>
  exists(
    knex,
    `key_column_usage WHERE LOWER(column_name) = 'tenant_id'
      AND LOWER(referenced_table_name) = 'tenants'`,
    [],
  );

exports.up = async (knex) => {
  if (!(await hasTable(knex, TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.bigIncrements();
      table.bigInteger('tenant_id').unsigned().notNullable();
      // Which webhook it came from, such as `payments:stripe`.
      table.string('source', 40).notNullable();
      table.string('event_id', 191).notNullable();
      // Events with the same key are applied one after the other.
      table.string('order_key', 255).notNullable();
      table.text('payload').notNullable();
      table.dateTime('occurred_at').notNullable();
      table.dateTime('received_at').notNullable();
      // `waiting` or `failed`.
      table.string('status', 20).notNullable().defaultTo('waiting');
      table.integer('attempts').unsigned().notNullable().defaultTo(0);
      table.string('last_error', 100).nullable();
      table.dateTime('next_attempt_at').nullable();
    });
  }
  // One event has one row, however often it is delivered.
  if (!(await hasIndex(knex, UNIQUE))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.unique(['source', 'event_id'], { indexName: UNIQUE });
    });
  }
  if (!(await hasIndex(knex, INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(['tenant_id', 'order_key'], INDEX);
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

exports.down = (knex) => knex.schema.dropTableIfExists('ob_held_webhooks');
