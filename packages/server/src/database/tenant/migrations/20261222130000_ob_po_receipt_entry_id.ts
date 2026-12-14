import type { Knex } from 'knex';

/**
 * Evenbooks M7-3c: the bill entry (`items_entries.id`) or expense category
 * (`expense_transaction_categories.id`) a purchase order receipt sits on. Receipts are matched to
 * their line by this id first when the document is edited; null for receipts written before it.
 * See docs/evenbooks/design/m7-po-1099-mileage.md (3c, receipt matching).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ob_purchase_order_receipts', (table) => {
    table.integer('document_entry_id').unsigned().nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ob_purchase_order_receipts', (table) => {
    table.dropColumn('document_entry_id');
  });
}
