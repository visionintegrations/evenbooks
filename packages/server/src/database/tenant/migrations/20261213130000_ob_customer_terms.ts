import type { Knex } from 'knex';

/**
 * Evenbooks A4: payment terms list, per-customer profile (terms, parent customer,
 * tax exemption, credit limit) and the term used on each invoice.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_payment_terms', (table) => {
    table.increments();
    table.string('name', 100).notNullable().unique();
    table.string('type', 20).notNullable().defaultTo('days');
    table.integer('due_days').unsigned().nullable();
    table.integer('day_of_month').unsigned().nullable();
    table.integer('due_next_month_within_days').unsigned().nullable();
    table.boolean('active').notNullable().defaultTo(true);
    table.boolean('is_default').notNullable().defaultTo(false);
    table.timestamps();
  });

  const now = new Date();
  await knex('ob_payment_terms').insert(
    [
      ['Due on receipt', 0],
      ['Net 15', 15],
      ['Net 30', 30],
      ['Net 60', 60],
    ].map(([name, dueDays]) => ({
      name,
      type: 'days',
      due_days: dueDays,
      active: true,
      is_default: false,
      created_at: now,
    })),
  );

  await knex.schema.createTable('ob_customer_profiles', (table) => {
    table
      .integer('customer_id')
      .unsigned()
      .primary()
      .references('id')
      .inTable('contacts')
      .onDelete('CASCADE');
    table
      .integer('payment_term_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('ob_payment_terms');
    table
      .integer('parent_customer_id')
      .unsigned()
      .nullable()
      .index()
      .references('id')
      .inTable('contacts');
    table.boolean('bill_with_parent').notNullable().defaultTo(false);
    table.boolean('tax_exempt').notNullable().defaultTo(false);
    table.string('tax_exempt_reason', 50).nullable();
    table.string('tax_exemption_details', 255).nullable();
    table.decimal('credit_limit', 13, 3).nullable();
    table.timestamps();
  });

  await knex.schema.alterTable('sales_invoices', (table) => {
    table
      .integer('payment_term_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('ob_payment_terms');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('sales_invoices', (table) => {
    table.dropForeign(['payment_term_id']);
    table.dropColumn('payment_term_id');
  });
  await knex.schema.dropTable('ob_customer_profiles');
  await knex.schema.dropTable('ob_payment_terms');
}
