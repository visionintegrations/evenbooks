import type { Knex } from 'knex';

/**
 * Evenbooks M7d: processing fees and partial refunds of online payments (tenant DB).
 * - `ob_payment_intents` gains `refunded_amount` (money returned at the provider) and `fee_status`.
 * - `ob_payment_refunds`: one row per refund, requested in Evenbooks or reported by the provider.
 * - `ob_payment_fees`: one fee document per intent (GL `reference_type = 'ObPaymentFee'`).
 * Neither table is ever hard-deleted. See docs/evenbooks/design/m7d-refunds-fees.md.
 *
 * Idempotent: every column and table is added only if missing, so a re-run is a no-op.
 */
export async function up(knex: Knex): Promise<void> {
  const hasRefunded = await knex.schema.hasColumn(
    'ob_payment_intents',
    'refunded_amount',
  );
  const hasFeeStatus = await knex.schema.hasColumn(
    'ob_payment_intents',
    'fee_status',
  );
  if (!hasRefunded || !hasFeeStatus) {
    await knex.schema.alterTable('ob_payment_intents', (table) => {
      if (!hasRefunded) {
        table.decimal('refunded_amount', 13, 3).notNullable().defaultTo(0);
      }
      if (!hasFeeStatus) table.string('fee_status', 12).nullable();
    });
  }
  if (!hasRefunded) {
    await knex('ob_payment_intents')
      .where('status', 'refunded')
      .update({ refunded_amount: knex.raw('COALESCE(received_amount, 0)') });
  }

  if (!(await knex.schema.hasTable('ob_payment_refunds'))) {
    await knex.schema.createTable('ob_payment_refunds', (table) => {
      table.increments();
      table.integer('intent_id').unsigned().notNullable().index();
      table.integer('payment_received_id').unsigned().nullable().index();
      table.string('provider', 20).notNullable();
      table.string('attempt_id', 32).nullable().unique();
      table.string('provider_refund_id', 100).nullable();
      table.decimal('amount', 13, 3).notNullable();
      table.decimal('credit_part', 13, 3).notNullable().defaultTo(0);
      table.decimal('applied_part', 13, 3).notNullable().defaultTo(0);
      table.string('currency_code', 3).notNullable();
      table.string('status', 12).notNullable().defaultTo('requested');
      table.string('kind', 10).nullable();
      table.integer('deposit_account_id').unsigned().nullable();
      table.integer('receivable_account_id').unsigned().nullable();
      table.date('refund_date').nullable();
      table.string('reason', 500).nullable();
      table.string('review_reason', 100).nullable();
      table.string('source', 10).notNullable().defaultTo('app');
      table.integer('requested_by').unsigned().nullable();
      table.dateTime('completed_at').nullable();
      table.timestamps();
      table.unique(['provider', 'provider_refund_id']);
    });
    // History: one `void` row per intent M7c already refunded.
    const refunded = await knex('ob_payment_intents')
      .where('status', 'refunded')
      .select(
        'id',
        'payment_received_id',
        'provider',
        'provider_refund_id',
        'received_amount',
        'currency_code',
        'refunded_at',
      );
    if (refunded.length) {
      await knex('ob_payment_refunds').insert(
        refunded.map((i) => ({
          intent_id: i.id,
          payment_received_id: i.payment_received_id,
          provider: i.provider,
          provider_refund_id: i.provider_refund_id,
          amount: i.received_amount ?? 0,
          currency_code: i.currency_code,
          status: 'succeeded',
          kind: 'void',
          source: 'app',
          completed_at: i.refunded_at,
          created_at: i.refunded_at ?? knex.fn.now(),
        })),
      );
    }
  }

  if (!(await knex.schema.hasTable('ob_payment_fees'))) {
    await knex.schema.createTable('ob_payment_fees', (table) => {
      table.increments();
      table.integer('intent_id').unsigned().notNullable().unique();
      table.integer('payment_received_id').unsigned().nullable().index();
      table.integer('fee_account_id').unsigned().notNullable();
      table.integer('deposit_account_id').unsigned().notNullable();
      table.decimal('amount', 13, 3).notNullable();
      table.string('currency_code', 3).notNullable();
      table.date('fee_date').notNullable();
      table.string('provider_fee_ref', 100).nullable();
      table.dateTime('voided_at').nullable();
      table.integer('voided_by').unsigned().nullable();
      table.string('void_reason', 500).nullable();
      table.timestamps();
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('ob_payment_fees');
  await knex.schema.dropTableIfExists('ob_payment_refunds');
  const cols = [];
  for (const c of ['refunded_amount', 'fee_status']) {
    if (await knex.schema.hasColumn('ob_payment_intents', c)) cols.push(c);
  }
  if (cols.length) {
    await knex.schema.alterTable('ob_payment_intents', (table) => {
      cols.forEach((c) => table.dropColumn(c));
    });
  }
}
