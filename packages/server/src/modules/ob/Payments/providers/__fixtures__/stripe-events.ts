/**
 * Evenbooks M7c: Stripe webhook events in the shape Stripe sends them (API version 2024-06-20),
 * trimmed to the fields the adapter reads. Ids are made up; nothing here came from a live account.
 * Unit tests sign them with a fake secret through Stripe's own `generateTestHeaderString`.
 */
export const FAKE_WEBHOOK_SECRET = 'test-webhook-secret-not-real';
export const FAKE_SECRET_KEY = 'test-api-key-not-real';

const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_test_fixture_1',
  object: 'checkout.session',
  amount_total: 20000,
  currency: 'usd',
  client_reference_id: 'pubref_fixture_1',
  metadata: { ob_intent_ref: 'pubref_fixture_1' },
  mode: 'payment',
  payment_intent: 'pi_test_fixture_1',
  payment_method_types: ['card'],
  payment_status: 'paid',
  status: 'complete',
  ...over,
});

const event = (
  id: string,
  type: string,
  object: Record<string, unknown>,
  created = 1767261600, // 2026-01-01T10:00:00Z
) => ({
  id,
  object: 'event',
  api_version: '2024-06-20',
  created,
  livemode: false,
  pending_webhooks: 1,
  type,
  data: { object },
});

export const checkoutCompletedCard = event(
  'evt_test_completed_card',
  'checkout.session.completed',
  session(),
);

/** ACH: the session completes unpaid; the money arrives later (async_payment_succeeded). */
export const checkoutCompletedAchPending = event(
  'evt_test_completed_ach',
  'checkout.session.completed',
  session({
    payment_method_types: ['us_bank_account'],
    payment_status: 'unpaid',
  }),
);

export const asyncPaymentSucceeded = event(
  'evt_test_async_ok',
  'checkout.session.async_payment_succeeded',
  session({ payment_method_types: ['us_bank_account'] }),
);

export const asyncPaymentFailed = event(
  'evt_test_async_failed',
  'checkout.session.async_payment_failed',
  session({
    payment_method_types: ['us_bank_account'],
    payment_status: 'unpaid',
  }),
);

export const checkoutExpired = event(
  'evt_test_expired',
  'checkout.session.expired',
  session({ payment_status: 'unpaid', status: 'expired' }),
);

/** An upstream (classic UI) invoice checkout: no `ob_intent_ref`, so the adapter must ignore it. */
export const upstreamCheckoutCompleted = event(
  'evt_test_upstream',
  'checkout.session.completed',
  session({
    id: 'cs_test_upstream',
    metadata: { saleInvoiceId: '12' },
    client_reference_id: null,
  }),
);

const refund = (over: Record<string, unknown> = {}) => ({
  id: 're_test_fixture_1',
  object: 'refund',
  amount: 20000,
  currency: 'usd',
  payment_intent: 'pi_test_fixture_1',
  status: 'succeeded',
  metadata: {
    ob_intent_ref: 'pubref_fixture_1',
    ob_provider_ref: 'cs_test_fixture_1',
  },
  ...over,
});

export const refundUpdatedSucceeded = event(
  'evt_test_refund_ok',
  'refund.updated',
  refund(),
);

export const chargeRefundUpdatedSucceeded = event(
  'evt_test_charge_refund_ok',
  'charge.refund.updated',
  refund(),
);

export const refundCreatedPending = event(
  'evt_test_refund_pending',
  'refund.created',
  refund({ status: 'pending' }),
);

/** A pending refund that later fails (e.g. the card was closed) or is canceled. */
export const refundFailed = event(
  'evt_test_refund_failed',
  'refund.failed',
  refund({ status: 'failed', failure_reason: 'expired_or_canceled_card' }),
);

export const refundUpdatedFailed = event(
  'evt_test_refund_updated_failed',
  'refund.updated',
  refund({ status: 'failed', failure_reason: 'lost_or_stolen_card' }),
);

export const chargeRefundUpdatedCanceled = event(
  'evt_test_charge_refund_canceled',
  'charge.refund.updated',
  refund({ status: 'canceled' }),
);

export const refundUpdatedRequiresAction = event(
  'evt_test_refund_requires_action',
  'refund.updated',
  refund({ status: 'requires_action' }),
);

/** A dashboard refund that fails: no Evenbooks metadata, so it is ignored too. */
export const dashboardRefundFailed = event(
  'evt_test_refund_dashboard_failed',
  'refund.failed',
  refund({ id: 're_test_dashboard', status: 'failed', metadata: {} }),
);

/** A refund made in the Stripe dashboard: no Evenbooks metadata, so it is ignored. */
export const dashboardRefund = event(
  'evt_test_refund_dashboard',
  'refund.updated',
  refund({ id: 're_test_dashboard', metadata: {} }),
);

export const unrelatedEvent = event('evt_test_customer', 'customer.created', {
  id: 'cus_test_1',
  object: 'customer',
});

/** M7d: a partial refund requested in Evenbooks: carries the refund attempt id in its metadata. */
export const partialRefundWithAttempt = event(
  'evt_test_refund_partial',
  'refund.updated',
  refund({
    id: 're_test_partial',
    amount: 5000,
    metadata: {
      ob_intent_ref: 'pubref_fixture_1',
      ob_provider_ref: 'cs_test_fixture_1',
      ob_refund_attempt: '0123456789abcdef',
    },
  }),
);

/**
 * M7d: the Checkout Session with its charge's balance transaction expanded, as
 * `checkout.sessions.retrieve(id, { expand: ['payment_intent.latest_charge.balance_transaction'] })`
 * returns it. Trimmed; made-up ids.
 */
export const sessionWithBalanceTransaction = {
  id: 'cs_test_fixture_1',
  object: 'checkout.session',
  payment_intent: {
    id: 'pi_test_fixture_1',
    object: 'payment_intent',
    latest_charge: {
      id: 'ch_test_fixture_1',
      object: 'charge',
      balance_transaction: {
        id: 'txn_test_fixture_1',
        object: 'balance_transaction',
        amount: 20000,
        currency: 'usd',
        fee: 610,
        net: 19390,
        type: 'charge',
      },
    },
  },
};
