import type { Knex } from 'knex';

/** Evenbooks M8 P2: credit card credits (a refund onto a credit card) and their category lines. */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_credit_card_credits', (table) => {
    table.increments();
    table
      .integer('card_account_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('accounts');
    table.integer('payee_id').unsigned().nullable().index();
    table.date('credit_date').notNullable().index();
    table.string('reference_no', 100).nullable();
    table.text('memo').nullable();
    table.decimal('total', 13, 3).notNullable();
    table.string('currency_code', 3).notNullable();
    table.integer('branch_id').unsigned().nullable();
    table.integer('user_id').unsigned().nullable();
    table.dateTime('voided_at').nullable();
    table.integer('voided_by').unsigned().nullable();
    table.string('void_reason', 255).nullable();
    table.dateTime('deleted_at').nullable();
    table.timestamps();
  });

  await knex.schema.createTable('ob_credit_card_credit_lines', (table) => {
    table.increments();
    table
      .integer('credit_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_credit_card_credits')
      .onDelete('CASCADE');
    table.integer('index').unsigned().notNullable().defaultTo(1);
    table
      .integer('account_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('accounts');
    table.string('description', 255).nullable();
    table.decimal('amount', 13, 3).notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('ob_credit_card_credit_lines');
  await knex.schema.dropTable('ob_credit_card_credits');
}
