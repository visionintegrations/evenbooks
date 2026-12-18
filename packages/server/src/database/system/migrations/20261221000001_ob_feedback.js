/**
 * Evenbooks beta feedback (system DB): one row per message, stored before it is
 * sent to GitHub so nothing is lost when GitHub is down. Tenant and user ids are
 * kept only here. Idempotent.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasTable('ob_feedback')) {
    if (!(await knex.schema.hasColumn('ob_feedback', 'reference'))) {
      await knex.schema.alterTable('ob_feedback', (table) => {
        table.string('reference', 32).nullable();
      });
    }
    return;
  }
  await knex.schema.createTable('ob_feedback', (table) => {
    table.bigIncrements();
    table.bigInteger('tenant_id').unsigned().nullable();
    table.integer('user_id').unsigned().notNullable();
    table.string('kind', 10).notNullable();
    table.text('message').notNullable();
    table.string('page', 200).notNullable();
    table.string('app_version', 40).notNullable();
    table.string('reference', 32).nullable();
    table.string('status', 10).notNullable().defaultTo('pending');
    table.integer('attempts').unsigned().notNullable().defaultTo(0);
    table.integer('issue_number').unsigned().nullable();
    table.string('last_error', 60).nullable();
    table.dateTime('created_at').notNullable();
    table.dateTime('updated_at').notNullable();
    table.dateTime('sent_at').nullable();
    table.index(['status', 'updated_at'], 'ob_feedback_status_updated');
    table.index(['user_id', 'created_at'], 'ob_feedback_user_created');
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('ob_feedback');
};
