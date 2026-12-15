import type { Knex } from 'knex';

/** Same text as `PAYMENT_VOIDED_REVIEW_REASON` (VoidedOnlinePayment.subscriber), copied so the
 * migration does not depend on app code. */
const PAYMENT_VOIDED_REVIEW_REASON =
  'payment voided; refund at provider not issued';

/**
 * Evenbooks: backfill for VoidedOnlinePaymentSubscriber. An online payment (`succeeded` intent)
 * whose Payment Received was voided before the subscriber existed still has the money at the
 * provider, so it is flagged for review with the subscriber's reason. Only intents without a
 * review note are touched, so an existing note is never overwritten.
 *
 * Additive data fix: idempotent (a flagged row has a note and is skipped on a re-run), and a
 * tenant without the payments or voids tables is skipped. down() is a no-op: the flag is the
 * correct state and a reviewer may already have acted on it.
 */
export async function up(knex: Knex): Promise<void> {
  if (
    !(await knex.schema.hasTable('ob_payment_intents')) ||
    !(await knex.schema.hasTable('ob_document_voids'))
  ) {
    return;
  }
  await knex('ob_payment_intents')
    .where('status', 'succeeded')
    .whereNotNull('payment_received_id')
    .where((q) => q.whereNull('review_reason').orWhere('review_reason', ''))
    .whereExists((q) =>
      q
        .select(knex.raw('1'))
        .from('ob_document_voids')
        .where('ob_document_voids.document_type', 'PaymentReceive')
        .whereRaw(
          'ob_document_voids.document_id = ob_payment_intents.payment_received_id',
        ),
    )
    .update({
      needs_review: true,
      review_reason: PAYMENT_VOIDED_REVIEW_REASON,
      updated_at: knex.fn.now(),
    });
}

export async function down(): Promise<void> {
  // No-op: see above.
}
