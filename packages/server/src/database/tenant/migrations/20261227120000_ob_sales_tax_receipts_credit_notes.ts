import type { Knex } from 'knex';

/**
 * Evenbooks P4a (D1): sales tax on sales receipts and credit memos, as on invoices. Existing rows
 * get no tax (0, exclusive), so their totals and GL are unchanged. Same precision as the 2024
 * invoice/bill change (`20240801130829_...`). This file name is frozen once run on any database.
 * See docs/evenbooks/design/p4-credits-paid-at-sale.md.
 */
const TABLES = ['sales_receipts', 'credit_notes'];

export async function up(knex: Knex): Promise<void> {
  for (const table of TABLES) {
    await knex.schema.alterTable(table, (t) => {
      t.boolean('is_inclusive_tax').defaultTo(false);
      t.decimal('tax_amount_withheld', 13, 2).defaultTo(0);
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const table of TABLES) {
    await knex.schema.alterTable(table, (t) => {
      t.dropColumn('is_inclusive_tax');
      t.dropColumn('tax_amount_withheld');
    });
  }
}
