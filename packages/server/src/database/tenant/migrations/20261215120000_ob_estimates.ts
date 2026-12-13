import type { Knex } from 'knex';

/**
 * Evenbooks B2: estimate responses (accepted/declined/closed) and estimate -> invoice links
 * for full conversion and progress invoicing. See docs/evenbooks/design/b2-estimates.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_estimate_responses', (table) => {
    table.increments();
    table.integer('estimate_id').unsigned().notNullable().unique();
    table.string('accepted_by', 100).nullable();
    table.dateTime('accepted_at').nullable();
    table.string('declined_by', 100).nullable();
    table.dateTime('declined_at').nullable();
    table.string('decline_reason', 500).nullable();
    table.string('responded_via', 10).nullable();
    table.string('responded_ip', 64).nullable();
    table.dateTime('closed_at').nullable();
    table.integer('closed_by').unsigned().nullable();
    table.timestamps();
  });

  await knex.schema.createTable('ob_estimate_invoices', (table) => {
    table.increments();
    table.integer('estimate_id').unsigned().notNullable().index();
    table.integer('invoice_id').unsigned().notNullable().index();
    table.string('kind', 10).notNullable();
    table.decimal('percentage', 7, 4).nullable();
    table.timestamps();
    table.unique(['estimate_id', 'invoice_id'], {
      indexName: 'ob_estimate_invoices_estimate_invoice_unique',
    });
  });

  await knex.schema.createTable('ob_estimate_invoice_lines', (table) => {
    table.increments();
    table
      .integer('estimate_invoice_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('ob_estimate_invoices')
      .onDelete('CASCADE');
    table.integer('estimate_id').unsigned().notNullable().index();
    table.integer('invoice_id').unsigned().notNullable().index();
    table.integer('estimate_entry_index').unsigned().notNullable();
    table.integer('invoice_entry_index').unsigned().notNullable();
    table.decimal('amount', 13, 3).notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_estimate_invoice_lines');
  await knex.schema.dropTableIfExists('ob_estimate_invoices');
  await knex.schema.dropTableIfExists('ob_estimate_responses');
}
