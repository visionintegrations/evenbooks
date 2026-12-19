import type { Knex } from 'knex';

/** Same text as `PAYMENT_VOIDED_REVIEW_REASON` (VoidedOnlinePayment.subscriber), copied so the
 * migration does not depend on app code. */
const PAYMENT_VOIDED_REVIEW_REASON =
  'payment voided; refund at provider not issued';

/** MySQL error code of a knex/mysql2 error. */
const errorCode = (e: any): string | undefined =>
  e?.nativeError?.code ?? e?.code;

/**
 * Whether the table exists. Not knex.schema.hasTable(): its information_schema
 * binding skips the engine's UPPER_SNAKE identifier mapper, so it is always
 * false on case-sensitive MySQL. `??` goes through the mapper.
 */
const tableExists = async (knex: Knex, table: string): Promise<boolean> => {
  try {
    await knex.raw('SELECT 1 FROM ?? LIMIT 0', [table]);
    return true;
  } catch (e) {
    if (errorCode(e) === 'ER_NO_SUCH_TABLE') return false;
    throw e;
  }
};

/**
 * Evenbooks: 20261231120000 was meant to flag online payments whose Payment Received was voided
 * before VoidedOnlinePaymentSubscriber existed, but its hasTable() guard skipped it on
 * case-sensitive MySQL. This does that backfill. Table and column names go through knex.ref(),
 * not raw SQL, because raw text is not mapped to upper case either.
 *
 * It runs later than intended, so it must not undo what happened since:
 * - A full refund leaves the intent `refunded`, which is not matched (the money went back). A
 *   `refunding` intent is left to the refund flow, which flags it if the refund fails.
 * - Any existing note is kept. A note stays after a reviewer clears the flag, so cleared flags
 *   are not raised again; an intent reviewed without a note is skipped unless the void is later.
 *
 * Idempotent: a flagged row has a note and is skipped on a re-run. down() is a no-op: the flag is
 * the correct state and a reviewer may already have acted on it.
 */
export async function up(knex: Knex): Promise<void> {
  if (
    !(await tableExists(knex, 'ob_payment_intents')) ||
    !(await tableExists(knex, 'ob_document_voids'))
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
        .where(
          'ob_document_voids.document_id',
          knex.ref('ob_payment_intents.payment_received_id'),
        )
        .where((r) =>
          r
            .whereNull('ob_payment_intents.reviewed_at')
            .orWhere(
              'ob_document_voids.voided_at',
              '>',
              knex.ref('ob_payment_intents.reviewed_at'),
            ),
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
