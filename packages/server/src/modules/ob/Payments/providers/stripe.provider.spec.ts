import Stripe from 'stripe';
import { ProviderRefundError, WebhookSignatureError } from './PaymentProvider';
import {
  STRIPE_PROVIDER_ID,
  STRIPE_SIGNATURE_HEADER,
  StripePaymentProvider,
  stripeProviderEnabled,
} from './stripe.provider';
import * as fx from './__fixtures__/stripe-events';

/**
 * Evenbooks M7c Stripe adapter. No network: webhook fixtures are signed with a fake secret through
 * Stripe's own `generateTestHeaderString` and verified with the real `constructEvent`; the checkout
 * and refund API calls go to jest mocks. CI never talks to Stripe.
 */

const ENV = {
  STRIPE_PAYMENT_SECRET_KEY: fx.FAKE_SECRET_KEY,
  STRIPE_PAYMENT_WEBHOOKS_SECRET: fx.FAKE_WEBHOOK_SECRET,
};

// A real client for the offline webhook helpers; every API resource used is replaced by a mock.
const realClient = new Stripe(fx.FAKE_SECRET_KEY, { apiVersion: '2024-06-20' });

const mockClient = () => {
  const client = {
    webhooks: realClient.webhooks,
    checkout: {
      sessions: {
        create: jest.fn(async () => ({
          id: 'cs_test_new',
          url: 'https://checkout.stripe.com/c/pay/cs_test_new',
        })),
        expire: jest.fn(async () => ({ id: 'cs_test_new' })),
        retrieve: jest.fn(async () => ({
          id: 'cs_test_fixture_1',
          payment_intent: 'pi_test_fixture_1',
        })),
      },
    },
    refunds: {
      create: jest.fn(async () => ({
        id: 're_test_new',
        status: 'succeeded',
      })),
    },
  };
  return client;
};

const now = new Date('2026-01-01T10:00:00Z');
const make = (env: Record<string, string | undefined> = ENV) => {
  const client = mockClient();
  const provider = new StripePaymentProvider(
    () => client as unknown as Stripe,
    env,
    () => now,
  );
  return { client, provider };
};

const signed = (
  event: unknown,
  secret = fx.FAKE_WEBHOOK_SECRET,
  timestamp?: number,
) => {
  const payload = JSON.stringify(event);
  const header = realClient.webhooks.generateTestHeaderString({
    payload,
    secret,
    ...(timestamp ? { timestamp } : {}),
  });
  return {
    body: Buffer.from(payload),
    headers: { [STRIPE_SIGNATURE_HEADER]: header },
  };
};

const verify = (provider: StripePaymentProvider, event: unknown) => {
  const { body, headers } = signed(event);
  return provider.verifyWebhook(body, headers);
};

describe('Evenbooks M7c Stripe adapter: enablement', () => {
  it('is off unless both upstream env keys are set', () => {
    expect(stripeProviderEnabled({})).toBe(false);
    expect(
      stripeProviderEnabled({ STRIPE_PAYMENT_SECRET_KEY: fx.FAKE_SECRET_KEY }),
    ).toBe(false);
    expect(
      stripeProviderEnabled({
        STRIPE_PAYMENT_WEBHOOKS_SECRET: fx.FAKE_WEBHOOK_SECRET,
      }),
    ).toBe(false);
    expect(
      stripeProviderEnabled({
        STRIPE_PAYMENT_SECRET_KEY: ' ',
        STRIPE_PAYMENT_WEBHOOKS_SECRET: fx.FAKE_WEBHOOK_SECRET,
      }),
    ).toBe(false);
    expect(stripeProviderEnabled(ENV)).toBe(true);
    expect(make().provider.isEnabled()).toBe(true);
    expect(make({}).provider.isEnabled()).toBe(false);
    expect(make().provider.id).toBe(STRIPE_PROVIDER_ID);
  });

  it('never builds the client while disabled', async () => {
    const factory = jest.fn();
    const p = new StripePaymentProvider(factory as any, {});
    expect(p.isEnabled()).toBe(false);
    expect(() => p.verifyWebhook(Buffer.from('{}'), {})).toThrow(
      WebhookSignatureError,
    );
    await expect(
      p.refund({
        providerRef: 'cs_1',
        amountMinor: 1,
        currency: 'USD',
        metadata: {},
        attemptId: 'a1',
      }),
    ).rejects.toThrow(ProviderRefundError);
    expect(factory).not.toHaveBeenCalled();
  });
});

describe('Evenbooks M7c Stripe adapter: checkout', () => {
  it('creates a Checkout Session for a card payment with the intent ref and no saleInvoiceId', async () => {
    const { client, provider } = make();
    const c = await provider.createCheckout({
      intentRef: 'pubref_1',
      amountMinor: 20000,
      currency: 'USD',
      methods: ['card'],
      description: 'Invoice INV-1',
      returnUrl: 'https://web/invoice/t?payment=pubref_1',
      cancelUrl: 'https://web/invoice/t',
      metadata: { ob_intent_ref: 'pubref_1' },
      checkoutBaseUrl: 'https://web',
    });
    expect(c).toEqual({
      providerRef: 'cs_test_new',
      redirectUrl: 'https://checkout.stripe.com/c/pay/cs_test_new',
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    });
    const [params, options] = client.checkout.sessions.create.mock
      .calls[0] as unknown as [any, any];
    expect(params).toMatchObject({
      mode: 'payment',
      payment_method_types: ['card'],
      client_reference_id: 'pubref_1',
      success_url: 'https://web/invoice/t?payment=pubref_1',
      cancel_url: 'https://web/invoice/t',
      metadata: { ob_intent_ref: 'pubref_1' },
      payment_intent_data: { metadata: { ob_intent_ref: 'pubref_1' } },
      expires_at: Math.floor(now.getTime() / 1000) + 3600,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: 20000,
            product_data: { name: 'Invoice INV-1' },
          },
        },
      ],
    });
    // The upstream checkout.session.completed subscriber acts only on saleInvoiceId.
    expect(params.metadata.saleInvoiceId).toBeUndefined();
    expect(options).toEqual({ idempotencyKey: 'ob_checkout_pubref_1' });
  });

  it('offers ACH (us_bank_account) for bank payments', async () => {
    const { client, provider } = make();
    await provider.createCheckout({
      intentRef: 'pubref_2',
      amountMinor: 5000,
      currency: 'USD',
      methods: ['bank'],
      description: 'Invoice INV-2',
      returnUrl: 'r',
      cancelUrl: 'c',
      metadata: {},
      checkoutBaseUrl: '',
    });
    const [params] = client.checkout.sessions.create.mock
      .calls[0] as unknown as [any];
    expect(params.payment_method_types).toEqual(['us_bank_account']);
    expect(params.metadata).toEqual({ ob_intent_ref: 'pubref_2' });
  });

  it('cancels by expiring the session and tolerates an already closed one', async () => {
    const { client, provider } = make();
    await provider.cancelCheckout('cs_test_new');
    expect(client.checkout.sessions.expire).toHaveBeenCalledWith('cs_test_new');
    client.checkout.sessions.expire.mockRejectedValueOnce(
      new Error('session is not open'),
    );
    await expect(provider.cancelCheckout('cs_test_new')).resolves.toBe(
      undefined,
    );
  });
});

describe('Evenbooks M7c Stripe adapter: webhook signature (constructEvent)', () => {
  it('accepts a correctly signed event', () => {
    const { provider } = make();
    expect(verify(provider, fx.checkoutCompletedCard)).not.toBeNull();
  });

  it('rejects a missing header, a forged signature, another secret and a tampered body', () => {
    const { provider } = make();
    const good = signed(fx.checkoutCompletedCard);
    expect(() => provider.verifyWebhook(good.body, {})).toThrow(
      WebhookSignatureError,
    );
    expect(() =>
      provider.verifyWebhook(good.body, {
        [STRIPE_SIGNATURE_HEADER]: `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
      }),
    ).toThrow(WebhookSignatureError);
    const other = signed(
      fx.checkoutCompletedCard,
      'test-other-webhook-secret-not-real',
    );
    expect(() => provider.verifyWebhook(other.body, other.headers)).toThrow(
      WebhookSignatureError,
    );
    const tampered = Buffer.from(
      good.body.toString().replace('20000', '90000'),
    );
    expect(() => provider.verifyWebhook(tampered, good.headers)).toThrow(
      WebhookSignatureError,
    );
  });

  it('rejects a signature older than the 5-minute tolerance', () => {
    const { provider } = make();
    const old = signed(
      fx.checkoutCompletedCard,
      fx.FAKE_WEBHOOK_SECRET,
      Math.floor(Date.now() / 1000) - 600,
    );
    expect(() => provider.verifyWebhook(old.body, old.headers)).toThrow(
      WebhookSignatureError,
    );
  });
});

describe('Evenbooks M7c Stripe adapter: event mapping', () => {
  const { provider } = make();

  it('card checkout completed and paid -> payment.succeeded', () => {
    expect(verify(provider, fx.checkoutCompletedCard)).toEqual({
      eventId: 'evt_test_completed_card',
      type: 'payment.succeeded',
      providerRef: 'cs_test_fixture_1',
      amountMinor: 20000,
      currency: 'USD',
      paidAt: '2026-01-01T10:00:00.000Z',
      method: 'card',
      feeMinor: null,
      // M7d: the payment intent id is a second route, for refunds made in the Stripe dashboard.
      altRefs: ['pi_test_fixture_1'],
    });
  });

  it('ACH completed but unpaid is pending (ignored); async success -> payment.succeeded by bank', () => {
    expect(verify(provider, fx.checkoutCompletedAchPending)).toBeNull();
    expect(verify(provider, fx.asyncPaymentSucceeded)).toMatchObject({
      eventId: 'evt_test_async_ok',
      type: 'payment.succeeded',
      providerRef: 'cs_test_fixture_1',
      amountMinor: 20000,
      method: 'bank',
    });
  });

  it('async failure -> payment.failed; expiry -> checkout.expired', () => {
    expect(verify(provider, fx.asyncPaymentFailed)).toMatchObject({
      type: 'payment.failed',
      providerRef: 'cs_test_fixture_1',
    });
    expect(verify(provider, fx.checkoutExpired)).toMatchObject({
      type: 'checkout.expired',
      providerRef: 'cs_test_fixture_1',
    });
  });

  it('succeeded refunds -> refund.succeeded keyed by the checkout session in the refund metadata', () => {
    for (const e of [
      fx.refundUpdatedSucceeded,
      fx.chargeRefundUpdatedSucceeded,
    ]) {
      expect(verify(provider, e)).toEqual({
        eventId: e.id,
        type: 'refund.succeeded',
        providerRef: 'cs_test_fixture_1',
        amountMinor: 20000,
        currency: 'USD',
        paidAt: '2026-01-01T10:00:00.000Z',
        method: null,
        feeMinor: null,
        refundId: 're_test_fixture_1',
      });
    }
  });

  it('failed and canceled refunds -> refund.failed keyed by the checkout session', () => {
    for (const e of [
      fx.refundFailed,
      fx.refundUpdatedFailed,
      fx.chargeRefundUpdatedCanceled,
    ]) {
      expect(verify(provider, e)).toEqual({
        eventId: e.id,
        type: 'refund.failed',
        providerRef: 'cs_test_fixture_1',
        amountMinor: 20000,
        currency: 'USD',
        paidAt: '2026-01-01T10:00:00.000Z',
        method: null,
        feeMinor: null,
        refundId: 're_test_fixture_1',
      });
    }
  });

  it('M7d: a dashboard refund (no metadata) maps to the payment intent route', () => {
    expect(verify(provider, fx.dashboardRefund)).toMatchObject({
      type: 'refund.succeeded',
      providerRef: 'pi_test_fixture_1',
      refundId: 're_test_dashboard',
      amountMinor: 20000,
    });
    expect(verify(provider, fx.dashboardRefund)).not.toHaveProperty(
      'refundAttemptId',
    );
    expect(verify(provider, fx.dashboardRefundFailed)).toMatchObject({
      type: 'refund.failed',
      providerRef: 'pi_test_fixture_1',
    });
  });

  it('M7d: a partial refund carries its amount and the Evenbooks attempt id', () => {
    expect(verify(provider, fx.partialRefundWithAttempt)).toMatchObject({
      type: 'refund.succeeded',
      providerRef: 'cs_test_fixture_1',
      amountMinor: 5000,
      refundId: 're_test_partial',
      refundAttemptId: '0123456789abcdef',
    });
  });

  it('ignores pending refunds, upstream checkouts and other event types', () => {
    expect(verify(provider, fx.refundCreatedPending)).toBeNull();
    expect(verify(provider, fx.refundUpdatedRequiresAction)).toBeNull();
    expect(verify(provider, fx.upstreamCheckoutCompleted)).toBeNull();
    expect(verify(provider, fx.unrelatedEvent)).toBeNull();
  });

  it('rejects a mapped event with a non-integer amount or a bad currency', () => {
    const bad = JSON.parse(JSON.stringify(fx.checkoutCompletedCard));
    bad.data.object.amount_total = 12.5;
    expect(() => verify(provider, bad)).toThrow(WebhookSignatureError);
    const cur = JSON.parse(JSON.stringify(fx.checkoutCompletedCard));
    cur.data.object.currency = 'dollars';
    expect(() => verify(provider, cur)).toThrow(WebhookSignatureError);
  });
});

describe('Evenbooks M7c Stripe adapter: refunds', () => {
  const input = {
    providerRef: 'cs_test_fixture_1',
    amountMinor: 20000,
    currency: 'USD',
    metadata: { ob_intent_ref: 'pubref_fixture_1' },
    attemptId: 'a1',
  };

  it('refunds the session payment intent in full, idempotently, with the session in the metadata', async () => {
    const { client, provider } = make();
    await expect(provider.refund(input)).resolves.toEqual({
      providerRefundId: 're_test_new',
      status: 'succeeded',
    });
    expect(client.checkout.sessions.retrieve).toHaveBeenCalledWith(
      'cs_test_fixture_1',
    );
    expect(client.refunds.create).toHaveBeenCalledWith(
      {
        payment_intent: 'pi_test_fixture_1',
        amount: 20000,
        reason: 'requested_by_customer',
        metadata: {
          ob_intent_ref: 'pubref_fixture_1',
          ob_provider_ref: 'cs_test_fixture_1',
        },
      },
      { idempotencyKey: 'ob_refund_cs_test_fixture_1_a1' },
    );
  });

  it('keys idempotency by attempt: one attempt retries with the same key, a new attempt gets a new key', async () => {
    const { client, provider } = make();
    await provider.refund(input);
    await provider.refund(input); // the same attempt retried
    // A refused attempt, then the user asks again: Stripe must not replay the stored error.
    await provider.refund({ ...input, attemptId: 'a2' });
    const keys = client.refunds.create.mock.calls.map(
      (c) =>
        (c as unknown as [unknown, { idempotencyKey: string }])[1]
          .idempotencyKey,
    );
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[2]).toBe('ob_refund_cs_test_fixture_1_a2');
  });

  it('maps pending and requires_action to pending', async () => {
    const { client, provider } = make();
    client.refunds.create.mockResolvedValueOnce({
      id: 're_1',
      status: 'pending',
    });
    expect((await provider.refund(input)).status).toBe('pending');
    client.refunds.create.mockResolvedValueOnce({
      id: 're_2',
      status: 'requires_action',
    });
    expect((await provider.refund(input)).status).toBe('pending');
  });

  it('throws ProviderRefundError on a failed refund, an unpaid session or a Stripe error', async () => {
    const { client, provider } = make();
    client.refunds.create.mockResolvedValueOnce({
      id: 're_3',
      status: 'failed',
    });
    await expect(provider.refund(input)).rejects.toThrow(ProviderRefundError);
    client.checkout.sessions.retrieve.mockResolvedValueOnce({
      id: 'cs_test_fixture_1',
      payment_intent: null,
    });
    await expect(provider.refund(input)).rejects.toThrow(ProviderRefundError);
    client.refunds.create.mockRejectedValueOnce(
      new Error('charge already refunded'),
    );
    await expect(provider.refund(input)).rejects.toThrow(ProviderRefundError);
  });
});

describe('Evenbooks M7d Stripe adapter: processing fee lookup (fixtures only)', () => {
  it('reads the fee from the expanded balance transaction', async () => {
    const { client, provider } = make();
    client.checkout.sessions.retrieve.mockResolvedValueOnce(
      fx.sessionWithBalanceTransaction as any,
    );
    await expect(provider.lookupFee('cs_test_fixture_1')).resolves.toEqual({
      feeMinor: 610,
      currency: 'USD',
      ref: 'txn_test_fixture_1',
    });
    expect(client.checkout.sessions.retrieve).toHaveBeenCalledWith(
      'cs_test_fixture_1',
      { expand: ['payment_intent.latest_charge.balance_transaction'] },
    );
  });

  it('returns null when the charge or balance transaction is not there yet, or Stripe errors', async () => {
    const { client, provider } = make();
    client.checkout.sessions.retrieve.mockResolvedValueOnce({
      id: 'cs_test_fixture_1',
      payment_intent: 'pi_test_fixture_1',
    } as any);
    await expect(provider.lookupFee('cs_test_fixture_1')).resolves.toBeNull();
    const pending = JSON.parse(
      JSON.stringify(fx.sessionWithBalanceTransaction),
    );
    pending.payment_intent.latest_charge.balance_transaction = 'txn_test_1';
    client.checkout.sessions.retrieve.mockResolvedValueOnce(pending);
    await expect(provider.lookupFee('cs_test_fixture_1')).resolves.toBeNull();
    client.checkout.sessions.retrieve.mockRejectedValueOnce(new Error('down'));
    await expect(provider.lookupFee('cs_test_fixture_1')).resolves.toBeNull();
  });

  it('never calls Stripe while disabled', async () => {
    const { client, provider } = make({});
    await expect(provider.lookupFee('cs_test_fixture_1')).resolves.toBeNull();
    expect(client.checkout.sessions.retrieve).not.toHaveBeenCalled();
  });
});
