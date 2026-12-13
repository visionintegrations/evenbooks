import type { Knex } from 'knex';

/**
 * Evenbooks B1: customer deposits (retainers) held as a liability, and their
 * allocations (applications to invoices, refunds). Posted rows are voided, never deleted.
 * The default "Customer Deposits" account is created on first write by the service,
 * not here (the accounts seed runs after migrations on a new org).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_customer_deposits', (table) => {
    table.increments();
    table
      .integer('customer_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('contacts');
    table.date('deposit_date').notNullable().index();
    table.string('reference_no', 100).nullable();
    table.string('payment_method', 50).nullable();
    table.text('memo').nullable();
    table
      .integer('deposit_account_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('accounts');
    table
      .integer('liability_account_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('accounts');
    table.decimal('amount', 13, 3).notNullable();
    table.string('currency_code', 3).notNullable();
    table.integer('branch_id').unsigned().nullable();
    table.integer('user_id').unsigned().nullable();
    table.dateTime('voided_at').nullable();
    table.integer('voided_by').unsigned().nullable();
    table.string('void_reason', 255).nullable();
    table.dateTime('deleted_at').nullable();
    table.timestamps();
  });

  await knex.schema.createTable('ob_customer_deposit_allocations', (table) => {
    table.increments();
    table
      .integer('deposit_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_customer_deposits');
    table.string('type', 20).notNullable();
    table
      .integer('invoice_id')
      .unsigned()
      .nullable()
      .index()
      .references('id')
      .inTable('sales_invoices');
    table
      .integer('account_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('accounts');
    table.date('date').notNullable();
    table.decimal('amount', 13, 3).notNullable();
    table.string('reference_no', 100).nullable();
    table.text('memo').nullable();
    table.integer('user_id').unsigned().nullable();
    table.dateTime('voided_at').nullable();
    table.integer('voided_by').unsigned().nullable();
    table.string('void_reason', 255).nullable();
    table.timestamps();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('ob_customer_deposit_allocations');
  await knex.schema.dropTable('ob_customer_deposits');
}
