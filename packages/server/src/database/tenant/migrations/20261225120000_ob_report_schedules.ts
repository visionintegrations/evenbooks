import type { Knex } from 'knex';

/**
 * Evenbooks M7.4e: report email schedules and their run log. A run row is the send claim: one per
 * schedule and run key (the run date for scheduled sends, `manual:<uuid>` for Send now), unique, so two
 * workers or a repeated run-due send once (AR7). A run row is written as `sending` before the email goes out and updated after,
 * so a crash mid-send can never cause a second email. Run rows are kept forever; deleting a schedule only ends it.
 * See docs/evenbooks/design/m7-scheduled-reports.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_report_schedules', (table) => {
    table.increments();
    // No FK: deleting a saved report must keep working (C3); its schedules then skip and end.
    table.integer('saved_report_id').unsigned().notNullable().index();
    table.string('repeat_type', 20).notNullable();
    table.integer('every_n').unsigned().notNullable().defaultTo(1);
    table.tinyint('weekday').unsigned().nullable();
    table.tinyint('day_of_month').unsigned().nullable();
    table.tinyint('second_day').unsigned().nullable();
    table.date('start_date').notNullable();
    table.date('next_run_date').nullable();
    table.string('end_type', 20).notNullable().defaultTo('none');
    table.date('end_date').nullable();
    table.integer('end_after').unsigned().nullable();
    table.integer('remaining_runs').unsigned().nullable();
    table.text('to_recipients').notNullable();
    table.text('cc_recipients').nullable();
    table.string('subject', 200).notNullable();
    table.text('note').nullable();
    table.boolean('attach_pdf').notNullable().defaultTo(true);
    table.boolean('attach_xlsx').notNullable().defaultTo(false);
    table.boolean('body_table').notNullable().defaultTo(false);
    table.integer('run_as_user_id').unsigned().notNullable();
    table.string('status', 20).notNullable().defaultTo('active');
    table.dateTime('last_run_at').nullable();
    table.string('last_status', 20).nullable();
    table.string('last_error', 255).nullable();
    table.timestamps();
    table.index(['status', 'next_run_date'], 'ob_report_schedules_due_idx');
  });

  await knex.schema.createTable('ob_report_schedule_runs', (table) => {
    table.increments();
    table
      .integer('schedule_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_report_schedules');
    table.string('run_key', 60).notNullable();
    table.date('run_date').notNullable();
    table.string('kind', 20).notNullable();
    table.string('status', 20).notNullable();
    table.string('error', 255).nullable();
    table.text('recipients').nullable();
    table.text('rejected_recipients').nullable();
    table.date('period_from').nullable();
    table.date('period_to').nullable();
    table.integer('attachment_bytes').unsigned().nullable();
    table.integer('triggered_by').unsigned().nullable();
    table.dateTime('sent_at').nullable();
    table.dateTime('created_at').notNullable();
    table.unique(['schedule_id', 'run_key'], {
      indexName: 'ob_report_schedule_runs_claim_unique',
    });
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_report_schedule_runs');
  await knex.schema.dropTableIfExists('ob_report_schedules');
}
