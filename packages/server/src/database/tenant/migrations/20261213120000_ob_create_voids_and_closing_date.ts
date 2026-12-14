import type { Knex } from 'knex';

/**
 * Evenbooks (A1): void records for posted documents and the closing-date (close the books)
 * settings. See docs/evenbooks/design/a1-void-and-closing-date.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_document_voids', (table) => {
    table.increments();
    table.string('document_type', 40).notNullable();
    table.integer('document_id').unsigned().notNullable();
    table.date('document_date').nullable();
    table.datetime('voided_at').notNullable();
    table.integer('voided_by').unsigned().nullable();
    table.string('reason', 255).nullable();
    table.integer('reversed_entries').unsigned().notNullable().defaultTo(0);
    // Original header, lines and ledger rows (JSON).
    table.text('snapshot', 'longtext').nullable();
    table.unique(['document_type', 'document_id']);
  });
  await knex.schema.createTable('ob_closing_date', (table) => {
    table.increments();
    table.date('closing_date').nullable();
    table.string('mode', 16).notNullable().defaultTo('warn');
    table.string('password_hash', 255).nullable();
    table.integer('updated_by').unsigned().nullable();
    table.datetime('updated_at').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_closing_date');
  await knex.schema.dropTableIfExists('ob_document_voids');
}
