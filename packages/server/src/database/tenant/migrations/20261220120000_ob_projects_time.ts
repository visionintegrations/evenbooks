import type { Knex } from 'knex';

/**
 * Evenbooks M7.2: projects (adopts the dormant upstream `projects` table), employees,
 * effective-dated labor cost rates and non-posting time activities.
 * See docs/evenbooks/design/m7-projects-time.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('projects', (table) => {
    table.date('start_date').nullable();
    table.text('description').nullable();
    table.integer('created_by').unsigned().nullable();
    table.dateTime('completed_at').nullable();
  });
  await knex.schema.alterTable('projects', (table) => {
    table.decimal('cost_estimate', 13, 3).nullable().alter();
  });
  await knex('projects').whereNull('status').update({ status: 'in_progress' });
  await knex.schema.alterTable('projects', (table) => {
    table.index(['contact_id', 'status']);
  });
  // Unique (customer, name) only when existing rows allow it (the upstream table had no rule).
  const duplicates = await knex('projects')
    .select('contact_id', 'name')
    .count({ n: '*' })
    .groupBy('contact_id', 'name')
    .having(knex.raw('count(*) > 1'));
  if (!duplicates.length) {
    await knex.schema.alterTable('projects', (table) => {
      table.unique(['contact_id', 'name']);
    });
  }

  await knex.schema.createTable('ob_employees', (table) => {
    table.increments();
    table.string('display_name', 100).notNullable().unique();
    table.string('first_name', 100).nullable();
    table.string('last_name', 100).nullable();
    table.string('email', 255).nullable();
    table.string('phone', 50).nullable();
    table.boolean('active').notNullable().defaultTo(true);
    table.decimal('default_bill_rate', 13, 3).nullable();
    table.text('notes').nullable();
    table.timestamps();
  });

  await knex.schema.createTable('ob_cost_rates', (table) => {
    table.increments();
    table.string('worker_type', 10).notNullable();
    table.integer('worker_id').unsigned().notNullable();
    table.decimal('cost_rate', 13, 3).notNullable();
    table.date('effective_from').notNullable();
    table.timestamps();
    table.unique(['worker_type', 'worker_id', 'effective_from']);
  });

  await knex.schema.createTable('ob_time_activities', (table) => {
    table.increments();
    table.string('worker_type', 10).notNullable();
    table.integer('worker_id').unsigned().notNullable();
    table.date('date').notNullable();
    table
      .integer('customer_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('contacts');
    table
      .integer('project_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('projects');
    table
      .integer('item_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('items');
    table.string('description', 1000).nullable();
    table.integer('minutes').unsigned().notNullable();
    table.string('start_time', 5).nullable();
    table.string('end_time', 5).nullable();
    table.integer('break_minutes').unsigned().nullable();
    table.boolean('billable').notNullable().defaultTo(false);
    table.decimal('bill_rate', 13, 3).nullable();
    table.decimal('cost_rate', 13, 3).nullable();
    table.json('tracking_categories').nullable();
    table.string('timesheet_group_id', 36).nullable();
    table.string('status', 10).notNullable().defaultTo('unbilled');
    table
      .integer('invoice_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('sales_invoices');
    table.integer('invoice_line_index').unsigned().nullable();
    table.dateTime('billed_at').nullable();
    table.integer('created_by').unsigned().nullable();
    table.timestamps();
    table.index(['customer_id', 'billable', 'status']);
    table.index(['project_id', 'date']);
    table.index(['worker_type', 'worker_id', 'date']);
    table.index(['invoice_id']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('ob_time_activities');
  await knex.schema.dropTable('ob_cost_rates');
  await knex.schema.dropTable('ob_employees');
  await knex.schema.alterTable('projects', (table) => {
    table.dropIndex(['contact_id', 'status']);
    table.dropColumn('start_date');
    table.dropColumn('description');
    table.dropColumn('created_by');
    table.dropColumn('completed_at');
  });
}
