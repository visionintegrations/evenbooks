import type { Knex } from 'knex';

/**
 * Evenbooks M7a: online payments (tenant DB). Intents, received provider events (the idempotency
 * claim) and per-invoice payment options. Nothing here is ever hard-deleted.
 * See docs/evenbooks/design/m7-portal-payments.md.
 *
 * Idempotent: each table is created only if missing, so a re-run after a partial run is a no-op.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('ob_payment_intents'))) {
    await knex.schema.createTable('ob_payment_intents', (table) => {
      table.increments();
      table.string('public_ref', 64).notNullable().unique();
      table
        .integer('invoice_id')
        .unsigned()
        .notNullable()
        .index()
        .references('id')
        .inTable('sales_invoices');
      table
        .integer('customer_id')
        .unsigned()
        .notNullable()
        .index()
        .references('id')
        .inTable('contacts');
      table.integer('link_id').unsigned().nullable().index();
      table.string('provider', 20).notNullable();
      table.string('provider_ref', 100).nullable();
      table.string('method', 10).nullable();
      table.decimal('amount', 13, 3).notNullable();
      table.string('currency_code', 3).notNullable();
      table.string('status', 12).notNullable().defaultTo('created').index();
      table.decimal('received_amount', 13, 3).nullable();
      table.decimal('applied_amount', 13, 3).nullable();
      table.decimal('fee_amount', 13, 3).nullable();
      table.integer('payment_received_id').unsigned().nullable().unique();
      table.boolean('needs_review').notNullable().defaultTo(false).index();
      table.string('review_reason', 100).nullable();
      table.string('review_note', 500).nullable();
      table.integer('reviewed_by').unsigned().nullable();
      table.dateTime('reviewed_at').nullable();
      table.string('payer_name', 255).nullable();
      table.string('payer_email', 255).nullable();
      table.string('client_ip', 64).nullable();
      table.dateTime('expires_at').nullable();
      table.dateTime('completed_at').nullable();
      table.timestamps();
      table.unique(['provider', 'provider_ref']);
    });
  }

  if (!(await knex.schema.hasTable('ob_payment_events'))) {
    await knex.schema.createTable('ob_payment_events', (table) => {
      table.increments();
      table.string('provider', 20).notNullable();
      table.string('provider_event_id', 100).notNullable();
      table.integer('intent_id').unsigned().nullable().index();
      table.string('type', 30).notNullable();
      table.string('payload_sha256', 64).notNullable();
      table.string('result', 10).notNullable();
      table.string('error', 500).nullable();
      table.dateTime('received_at').notNullable();
      table.unique(['provider', 'provider_event_id']);
    });
  }

  if (!(await knex.schema.hasTable('ob_invoice_payment_options'))) {
    await knex.schema.createTable('ob_invoice_payment_options', (table) => {
      table.increments();
      table
        .integer('invoice_id')
        .unsigned()
        .notNullable()
        .unique()
        .references('id')
        .inTable('sales_invoices');
      table.boolean('card').notNullable().defaultTo(true);
      table.boolean('bank').notNullable().defaultTo(true);
      table.boolean('allow_partial').notNullable().defaultTo(true);
      table.timestamps();
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_invoice_payment_options');
  await knex.schema.dropTableIfExists('ob_payment_events');
  await knex.schema.dropTableIfExists('ob_payment_intents');
}
