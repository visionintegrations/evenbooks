import type { Knex } from 'knex';

/**
 * Evenbooks M7-3a: vendor 1099 profile (flag + encrypted tax ID) and the
 * account-to-box map. See docs/evenbooks/design/m7-po-1099-mileage.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_vendor_tax_profiles', (table) => {
    table.increments();
    table
      .integer('vendor_id')
      .unsigned()
      .notNullable()
      .unique()
      .references('id')
      .inTable('contacts')
      .onDelete('CASCADE');
    // API field track_1099 (no digits in column names: the snake/camel mappers would not round-trip them).
    table.boolean('track_payments').notNullable().defaultTo(false);
    table.string('tax_id_type', 3).nullable();
    // AES-256-GCM ciphertext (TaxIdCryptoService); never plain text.
    table.text('tax_id_encrypted').nullable();
    table.string('tax_id_last4', 4).nullable();
    table.timestamps();
  });

  await knex.schema.createTable('ob_tax_form_account_boxes', (table) => {
    table.increments();
    table
      .integer('account_id')
      .unsigned()
      .notNullable()
      .unique()
      .references('id')
      .inTable('accounts')
      .onDelete('CASCADE');
    table.string('box', 10).notNullable();
    table.timestamps();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_tax_form_account_boxes');
  await knex.schema.dropTableIfExists('ob_vendor_tax_profiles');
}
