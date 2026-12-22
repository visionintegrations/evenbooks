import type { Knex } from 'knex';

/**
 * Evenbooks: a landed cost taken out of an inventory item lowers its stock value
 * with a negative, quantity-less row. The cost lot table is already signed.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('inventory_transactions', (table) => {
    table.decimal('rate', 13, 3).nullable().alter();
  });
}

/** Stays signed: negative rows may exist, and the signed column holds every old value. */
export async function down(): Promise<void> {}
