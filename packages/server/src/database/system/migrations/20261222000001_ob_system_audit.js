/**
 * Evenbooks system admin (system DB). See docs/evenbooks/SYSTEM_ADMIN.md.
 *
 * `ob_system_audit`: who used the system admin API, when, from which address, what they did and
 * why, plus refused attempts by signed-in users. `throttle_key` is set on refusals only; its
 * unique index keeps them at one row per user, reason and address per hour, on every server instance.
 *
 * Idempotent: a re-run on a DB where it already ran is a no-op.
 */
// The knex name mapper upper-cases table names but not the argument of hasTable, and the lookup is
// case-sensitive on some servers, so look for both.
const hasAudit = async (knex) =>
  (await knex.schema.hasTable('ob_system_audit')) ||
  (await knex.schema.hasTable('OB_SYSTEM_AUDIT'));

exports.up = async (knex) => {
  if (!(await hasAudit(knex))) {
    await knex.schema.createTable('ob_system_audit', (table) => {
      table.bigIncrements();
      table.integer('user_id').unsigned().notNullable();
      table.string('email', 255).nullable();
      table.string('ip', 64).nullable();
      table.string('outcome', 10).notNullable();
      table.string('action', 60).notNullable();
      table.string('reason', 255).nullable();
      table.string('throttle_key', 80).nullable();
      table.dateTime('created_at').notNullable();
      table.unique(['throttle_key'], { indexName: 'ob_system_audit_throttle' });
      table.index(['outcome', 'created_at'], 'ob_system_audit_outcome_created');
    });
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('ob_system_audit');
};
