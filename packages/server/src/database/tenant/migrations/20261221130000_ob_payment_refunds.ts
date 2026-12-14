import type { Knex } from 'knex';

/**
 * Evenbooks M7c: refund tracking on online payment intents. The intent status gains `refunding`
 * (fits the existing 12-character column). See docs/evenbooks/design/m7-portal-payments.md (M7c).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ob_payment_intents', (table) => {
    table.string('provider_refund_id', 100).nullable();
    table.dateTime('refund_requested_at').nullable();
    table.dateTime('refunded_at').nullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('ob_payment_intents', (table) => {
    table.dropColumn('provider_refund_id');
    table.dropColumn('refund_requested_at');
    table.dropColumn('refunded_at');
  });
}
