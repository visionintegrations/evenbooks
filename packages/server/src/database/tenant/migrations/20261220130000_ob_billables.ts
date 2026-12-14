import type { Knex } from 'knex';

/**
 * Evenbooks M7-3b: billable expense lines and the charges they create.
 * See docs/evenbooks/design/m7-po-1099-mileage.md (M7-3b).
 *
 * `ob_billable_charges.source_type` is a plain varchar (expense | bill | trip | time) shared
 * with mileage (M7-3d) and Projects time tracking (M7-2).
 */
export async function up(knex: Knex): Promise<void> {
  for (const table of ['items_entries', 'expense_transaction_categories']) {
    await knex.schema.alterTable(table, (t) => {
      t.boolean('billable').notNullable().defaultTo(false);
      t.integer('billable_customer_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('contacts');
    });
  }
  // Upstream DECIMAL(8,2) UNSIGNED overflows above 999,999.99.
  // Existing NULLs would make the NOT NULL alter fail, so zero them first.
  for (const table of ['bills', 'expenses_transactions']) {
    await knex(table)
      .whereNull('invoiced_amount')
      .update({ invoiced_amount: 0 });
    await knex.schema.alterTable(table, (t) => {
      t.decimal('invoiced_amount', 13, 3).notNullable().defaultTo(0).alter();
    });
  }

  await knex.schema.createTable('ob_billable_charges', (table) => {
    table.increments();
    table.string('source_type', 20).notNullable();
    table.integer('source_id').unsigned().notNullable();
    table.integer('source_line_index').unsigned().notNullable();
    table.integer('project_id').unsigned().nullable().index();
    table
      .integer('customer_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('contacts');
    table.string('description', 255).nullable();
    table.decimal('cost_amount', 13, 3).notNullable();
    table.string('currency_code', 3).notNullable();
    table.string('status', 10).notNullable().defaultTo('unbilled');
    table.decimal('markup_percent', 7, 3).nullable();
    table.decimal('markup_amount', 13, 3).notNullable().defaultTo(0);
    table
      .integer('invoice_id')
      .unsigned()
      .nullable()
      .index()
      .references('id')
      .inTable('sales_invoices');
    table.integer('invoice_line_index').unsigned().nullable();
    table.integer('invoice_markup_line_index').unsigned().nullable();
    table.dateTime('billed_at').nullable();
    table.timestamps();
    table.unique(['source_type', 'source_id', 'source_line_index'], {
      indexName: 'ob_billable_charges_source_unique',
    });
    table.index(
      ['customer_id', 'status'],
      'ob_billable_charges_customer_status',
    );
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_billable_charges');
  for (const table of ['expense_transaction_categories', 'items_entries']) {
    await knex.schema.alterTable(table, (t) => {
      t.dropForeign(['billable_customer_id']);
      t.dropColumn('billable_customer_id');
      t.dropColumn('billable');
    });
  }
  // Back to the upstream column (DECIMAL(8,2) UNSIGNED, nullable).
  for (const table of ['bills', 'expenses_transactions']) {
    await knex.schema.alterTable(table, (t) => {
      t.decimal('invoiced_amount').unsigned().nullable().defaultTo(0).alter();
    });
  }
}
