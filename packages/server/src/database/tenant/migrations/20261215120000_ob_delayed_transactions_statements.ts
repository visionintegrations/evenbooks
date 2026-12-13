import type { Knex } from 'knex';

/**
 * Evenbooks B3: delayed charges/credits (non-posting, pulled onto invoices) and saved
 * customer statement records. See docs/evenbooks/design/b3-delayed-charges-statements.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_delayed_transactions', (table) => {
    table.increments();
    table.string('type', 10).notNullable();
    table
      .integer('customer_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('contacts');
    table.date('transaction_date').notNullable().index();
    table.string('transaction_no', 100).nullable();
    table.text('memo').nullable();
    table.decimal('total', 13, 3).notNullable();
    table.string('currency_code', 3).notNullable();
    table.string('status', 10).notNullable().defaultTo('open');
    table
      .integer('invoice_id')
      .unsigned()
      .nullable()
      .index()
      .references('id')
      .inTable('sales_invoices');
    table.dateTime('closed_at').nullable();
    table.integer('user_id').unsigned().nullable();
    table.timestamps();
    table.index(['customer_id', 'status']);
    table.unique(['type', 'transaction_no']);
  });

  await knex.schema.createTable('ob_delayed_transaction_lines', (table) => {
    table.increments();
    table
      .integer('delayed_transaction_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_delayed_transactions')
      .onDelete('CASCADE');
    table.integer('index').unsigned().notNullable().defaultTo(1);
    table.integer('item_id').unsigned().nullable();
    table.string('description', 255).nullable();
    table.decimal('quantity', 13, 3).notNullable();
    table.decimal('rate', 13, 3).notNullable();
    table.decimal('amount', 13, 3).notNullable();
  });

  await knex.schema.createTable('ob_statements', (table) => {
    table.increments();
    table
      .integer('customer_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('contacts');
    table.string('statement_type', 20).notNullable();
    table.date('statement_date').notNullable();
    table.date('start_date').nullable();
    table.date('end_date').nullable();
    table.decimal('ending_balance', 13, 3).notNullable();
    table.string('currency_code', 3).notNullable();
    table.integer('user_id').unsigned().nullable();
    table.timestamps();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('ob_statements');
  await knex.schema.dropTable('ob_delayed_transaction_lines');
  await knex.schema.dropTable('ob_delayed_transactions');
}
