import type { Knex } from 'knex';

/**
 * Evenbooks C1: bank-feed file imports (de-dup per bank account), the bank-feed posting document
 * (add / split / transfer / reconcile service charge and interest) and bank rule settings.
 * See docs/evenbooks/design/c1-bank-feed.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_bank_feed_imports', (table) => {
    table.increments();
    table
      .integer('account_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('accounts');
    table.string('provider', 20).notNullable().defaultTo('file');
    table.string('format', 10).notNullable();
    table.string('file_name', 255).nullable();
    table.string('batch', 64).notNullable().index();
    table.integer('rows_total').unsigned().notNullable().defaultTo(0);
    table.integer('rows_imported').unsigned().notNullable().defaultTo(0);
    table.integer('rows_duplicate').unsigned().notNullable().defaultTo(0);
    table.decimal('statement_balance', 13, 3).nullable();
    table.date('statement_balance_date').nullable();
    table.integer('user_id').unsigned().nullable();
    table.dateTime('created_at').nullable();
  });

  await knex.schema.createTable('ob_bank_feed_lines', (table) => {
    table.increments();
    table
      .integer('uncategorized_transaction_id')
      .unsigned()
      .notNullable()
      .unique()
      .references('id')
      .inTable('uncategorized_cashflow_transactions')
      .onDelete('CASCADE');
    table
      .integer('account_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('accounts');
    table
      .integer('import_id')
      .unsigned()
      .nullable()
      .index()
      .references('id')
      .inTable('ob_bank_feed_imports');
    table.string('dedupe_key', 100).notNullable();
    table.string('fitid', 255).nullable();
    table.string('check_number', 50).nullable();
    table.unique(['account_id', 'dedupe_key']);
  });

  await knex.schema.createTable('ob_bank_feed_postings', (table) => {
    table.increments();
    table.string('kind', 20).notNullable();
    table
      .integer('bank_account_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('accounts');
    table.string('direction', 3).notNullable();
    table.date('date').notNullable().index();
    table.decimal('amount', 13, 3).notNullable();
    table.integer('payee_id').unsigned().nullable();
    table.text('memo').nullable();
    table.string('reference_no', 100).nullable();
    table.integer('uncategorized_transaction_id').unsigned().nullable().index();
    table.integer('rule_id').unsigned().nullable();
    table.integer('reconciliation_id').unsigned().nullable().index();
    table.string('currency_code', 3).notNullable();
    table.integer('user_id').unsigned().nullable();
    table.dateTime('voided_at').nullable();
    table.integer('voided_by').unsigned().nullable();
    table.string('void_reason', 255).nullable();
    table.timestamps();
  });

  await knex.schema.createTable('ob_bank_feed_posting_lines', (table) => {
    table.increments();
    table
      .integer('posting_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_bank_feed_postings')
      .onDelete('CASCADE');
    table.integer('index').unsigned().notNullable().defaultTo(1);
    table
      .integer('account_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('accounts');
    table.decimal('amount', 13, 3).notNullable();
    table.string('description', 255).nullable();
    table.integer('class_id').unsigned().nullable();
    table.integer('location_id').unsigned().nullable();
  });

  await knex.schema.createTable('ob_bank_rule_settings', (table) => {
    table.increments();
    table
      .integer('bank_rule_id')
      .unsigned()
      .notNullable()
      .unique()
      .references('id')
      .inTable('bank_rules')
      .onDelete('CASCADE');
    table.string('action', 10).notNullable().defaultTo('assign');
    table.boolean('auto_add').notNullable().defaultTo(false);
    table.integer('payee_id').unsigned().nullable();
    table.integer('class_id').unsigned().nullable();
    table.integer('location_id').unsigned().nullable();
    table.string('split_mode', 10).notNullable().defaultTo('none');
    table.json('splits').nullable();
    table.timestamps();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_bank_rule_settings');
  await knex.schema.dropTableIfExists('ob_bank_feed_posting_lines');
  await knex.schema.dropTableIfExists('ob_bank_feed_postings');
  await knex.schema.dropTableIfExists('ob_bank_feed_lines');
  await knex.schema.dropTableIfExists('ob_bank_feed_imports');
}
