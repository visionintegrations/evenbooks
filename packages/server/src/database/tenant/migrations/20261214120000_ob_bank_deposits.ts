import type { Knex } from 'knex';

/**
 * Evenbooks A5: bank deposits grouping payments held in Undeposited Funds.
 * Also inserts the Undeposited Funds account for any tenant that lacks it.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_bank_deposits', (table) => {
    table.increments();
    table
      .integer('deposit_account_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('accounts');
    table.date('deposit_date').notNullable().index();
    table.string('reference_no', 100).nullable();
    table.text('memo').nullable();
    table
      .integer('cash_back_account_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('accounts');
    table.decimal('cash_back_amount', 13, 3).notNullable().defaultTo(0);
    table.string('cash_back_memo', 255).nullable();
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

  await knex.schema.createTable('ob_bank_deposit_lines', (table) => {
    table.increments();
    table
      .integer('deposit_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_bank_deposits')
      .onDelete('CASCADE');
    table.integer('index').unsigned().notNullable().defaultTo(1);
    table.string('type', 20).notNullable();
    table.integer('source_id').unsigned().nullable();
    // `<type>:<id>` while the deposit is live, NULL once voided: one live deposit per payment.
    table.string('active_source_key', 40).nullable().unique();
    table
      .integer('account_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('accounts');
    table.integer('received_from_id').unsigned().nullable();
    table.string('description', 255).nullable();
    table.string('payment_method', 50).nullable();
    table.string('reference_no', 100).nullable();
    table.decimal('amount', 13, 3).notNullable();
    table.index(['type', 'source_id']);
  });

  // Existing tenants only: on a new org the accounts seed (which runs after all
  // migrations) inserts Undeposited Funds itself.
  const anyAccount = await knex('accounts')
    .whereNotNull('currency_code')
    .orderBy('id')
    .first();
  const existing = await knex('accounts')
    .where('slug', 'undeposited-funds')
    .first();
  if (anyAccount && !existing) {
    const codeTaken = await knex('accounts').where('code', '10003').first();
    const row: Record<string, unknown> = {
      name: 'Undeposited Funds',
      slug: 'undeposited-funds',
      account_type: 'cash',
      code: codeTaken ? null : '10003',
      description: '',
      active: 1,
      index: 1,
      predefined: 1,
      currency_code: anyAccount.currency_code ?? anyAccount.currencyCode,
      created_at: new Date(),
    };
    if (await knex.schema.hasColumn('accounts', 'detail_type')) {
      row.detail_type = 'undeposited_funds';
    }
    await knex('accounts').insert(row);
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('ob_bank_deposit_lines');
  await knex.schema.dropTable('ob_bank_deposits');
}
