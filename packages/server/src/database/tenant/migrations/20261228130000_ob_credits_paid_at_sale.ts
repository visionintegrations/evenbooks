import type { Knex } from 'knex';

/**
 * Evenbooks P4b: refund receipts and payment details (tenant DB).
 * - `ob_refund_receipts`: one row per refund receipt, linking the credit note and the full refund
 *   of it that the receipt created in one transaction. Never deleted; voiding sets `voided_at`.
 * - `ob_document_payment_details`: payment method and check no. of a sales document (refund
 *   receipt, sales receipt). Informational only: it posts nothing.
 * See docs/evenbooks/design/p4-credits-paid-at-sale.md (D2, D7).
 *
 * Idempotent: each table is created only if missing, so a re-run is a no-op.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('ob_refund_receipts'))) {
    await knex.schema.createTable('ob_refund_receipts', (table) => {
      table.increments();
      table.integer('credit_note_id').unsigned().notNullable().unique();
      table.integer('refund_credit_note_id').unsigned().notNullable().unique();
      table.integer('customer_id').unsigned().notNullable().index();
      table.integer('refund_account_id').unsigned().notNullable();
      table.decimal('amount', 13, 3).notNullable();
      table.date('date').notNullable();
      table.integer('created_by').unsigned().nullable();
      table.dateTime('voided_at').nullable();
      table.integer('voided_by').unsigned().nullable();
      table.string('void_reason', 500).nullable();
      table.timestamps();
    });
  }
  if (!(await knex.schema.hasTable('ob_document_payment_details'))) {
    await knex.schema.createTable('ob_document_payment_details', (table) => {
      table.increments();
      table.string('reference_type', 30).notNullable();
      table.integer('reference_id').unsigned().notNullable();
      table.string('payment_method', 20).nullable();
      table.string('check_number', 20).nullable();
      table.timestamps();
      table.unique(['reference_type', 'reference_id']);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_document_payment_details');
  await knex.schema.dropTableIfExists('ob_refund_receipts');
}
