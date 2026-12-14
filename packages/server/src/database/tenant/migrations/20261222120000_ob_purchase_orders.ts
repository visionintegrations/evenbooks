import type { Knex } from 'knex';

/**
 * Evenbooks M7-3c: purchase orders (non-posting), their lines, and the bill/expense lines
 * that received them. See docs/evenbooks/design/m7-po-1099-mileage.md (M7-3c).
 *
 * A line's `received_quantity` / `received_amount` is always recomputed from
 * `ob_purchase_order_receipts`, never incremented.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_purchase_orders', (table) => {
    table.increments();
    table.string('po_number', 50).notNullable();
    table
      .integer('vendor_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('contacts');
    table.date('po_date').notNullable();
    table
      .integer('ship_to_customer_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('contacts');
    table.text('shipping_address').nullable();
    table.string('ship_via', 100).nullable();
    table.text('vendor_message').nullable();
    table.text('memo').nullable();
    table.string('currency_code', 3).notNullable();
    table.decimal('exchange_rate', 13, 9).notNullable().defaultTo(1);
    table.decimal('total', 13, 3).notNullable().defaultTo(0);
    table.string('status', 10).notNullable().defaultTo('open');
    table.dateTime('closed_manually_at').nullable();
    table.integer('user_id').unsigned().nullable();
    table.timestamps();
    table.unique(['po_number'], { indexName: 'ob_purchase_orders_number' });
    table.index(['vendor_id', 'status'], 'ob_purchase_orders_vendor_status');
  });

  await knex.schema.createTable('ob_purchase_order_lines', (table) => {
    table.increments();
    table
      .integer('purchase_order_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_purchase_orders')
      .onDelete('CASCADE');
    table.integer('index').unsigned().notNullable().defaultTo(1);
    table.string('line_type', 10).notNullable();
    table
      .integer('account_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('accounts');
    table
      .integer('item_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('items');
    table.string('description', 255).nullable();
    table.decimal('quantity', 13, 3).notNullable().defaultTo(1);
    table.decimal('rate', 13, 3).notNullable().defaultTo(0);
    table.decimal('amount', 13, 3).notNullable().defaultTo(0);
    table.boolean('billable').notNullable().defaultTo(false);
    table
      .integer('billable_customer_id')
      .unsigned()
      .nullable()
      .references('id')
      .inTable('contacts');
    table.text('tracking_categories').nullable();
    table.decimal('received_quantity', 13, 3).notNullable().defaultTo(0);
    table.decimal('received_amount', 13, 3).notNullable().defaultTo(0);
    table.boolean('closed').notNullable().defaultTo(false);
  });

  await knex.schema.createTable('ob_purchase_order_receipts', (table) => {
    table.increments();
    table
      .integer('purchase_order_id')
      .unsigned()
      .notNullable()
      .index()
      .references('id')
      .inTable('ob_purchase_orders');
    table
      .integer('purchase_order_line_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_purchase_order_lines');
    table.string('document_type', 10).notNullable();
    table.integer('document_id').unsigned().notNullable();
    table.integer('document_line_index').unsigned().notNullable();
    // The document line's signature when it was received, for re-matching after engine edits.
    table.integer('document_item_id').unsigned().nullable();
    table.integer('document_account_id').unsigned().nullable();
    table.decimal('quantity', 13, 3).notNullable().defaultTo(0);
    table.decimal('amount', 13, 3).notNullable().defaultTo(0);
    table.timestamps();
    table.unique(
      [
        'purchase_order_line_id',
        'document_type',
        'document_id',
        'document_line_index',
      ],
      { indexName: 'ob_po_receipts_line_document' },
    );
    table.index(['document_type', 'document_id'], 'ob_po_receipts_document');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_purchase_order_receipts');
  await knex.schema.dropTableIfExists('ob_purchase_order_lines');
  await knex.schema.dropTableIfExists('ob_purchase_orders');
}
