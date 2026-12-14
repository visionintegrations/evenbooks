import type { Knex } from 'knex';

/**
 * Evenbooks M8 P3: a log of sales-form and statement emails the mail transport accepted, so the web can show
 * "Sent" (the engine's `delivered_at` means "posted", not "emailed"). Non-posting; rows are never edited.
 * See docs/evenbooks/design/m8-p3-send-print.md.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('ob_sent_mails', (table) => {
    table.increments();
    table.string('doc_type', 20).notNullable();
    table.integer('doc_id').unsigned().notNullable();
    table.string('sent_to', 2000).notNullable();
    table.string('subject', 500).nullable();
    table.dateTime('sent_at').notNullable();
    table.integer('user_id').unsigned().nullable();
    table.index(['doc_type', 'doc_id']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('ob_sent_mails');
}
