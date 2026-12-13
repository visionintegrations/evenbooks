import type { Knex } from 'knex';

/**
 * Evenbooks B4: recurring transaction templates for every type, and the run log that makes
 * generation idempotent (one row per template occurrence, unique). See design/b4-recurring.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_recurring_templates', (table) => {
    table.increments();
    table.string('name', 100).notNullable().unique();
    table.string('txn_type', 30).notNullable().index();
    table.string('schedule_type', 20).notNullable();
    table.string('frequency', 10).nullable();
    table.integer('repeat_interval').unsigned().nullable();
    table.date('start_date').nullable();
    table.date('end_date').nullable();
    table.integer('max_occurrences').unsigned().nullable();
    table.integer('days_in_advance').unsigned().notNullable().defaultTo(0);
    table.integer('remind_days_before').unsigned().notNullable().defaultTo(0);
    table.string('status', 20).notNullable().defaultTo('active');
    table.date('next_date').nullable();
    table.date('trigger_date').nullable();
    table.date('previous_date').nullable();
    table.integer('occurrences_count').unsigned().notNullable().defaultTo(0);
    table.integer('failure_count').unsigned().notNullable().defaultTo(0);
    table.text('last_error').nullable();
    table.integer('contact_id').unsigned().nullable().index();
    table.decimal('amount', 13, 3).notNullable().defaultTo(0);
    table.text('payload', 'longtext').notNullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamps();
    table.index(
      ['status', 'schedule_type', 'trigger_date'],
      'ob_recurring_due_idx',
    );
  });

  await knex.schema.createTable('ob_recurring_runs', (table) => {
    table.increments();
    table
      .integer('template_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_recurring_templates')
      .onDelete('CASCADE');
    // The occurrence date (scheduled) or use:<uuid> (manual): one transaction per key.
    table.string('occurrence_key', 60).notNullable();
    table.date('occurrence_date').nullable();
    table.string('kind', 20).notNullable();
    table.string('txn_type', 30).notNullable();
    table.integer('txn_id').unsigned().notNullable();
    table.dateTime('created_at').notNullable();
    table.unique(['template_id', 'occurrence_key'], {
      indexName: 'ob_recurring_runs_template_occurrence_unique',
    });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_recurring_runs');
  await knex.schema.dropTableIfExists('ob_recurring_templates');
}
