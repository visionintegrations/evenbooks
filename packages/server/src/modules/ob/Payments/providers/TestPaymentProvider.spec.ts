import {
  assertTestProviderAllowed,
  TEST_SIGNATURE_HEADER,
  TestPaymentProvider,
  testProviderEnabled,
} from './TestPaymentProvider';

const SECRET = 'unit-test-secret-not-a-key';

const event = {
  id: 'evt_1',
  type: 'payment.succeeded',
  providerRef: 'tp_abc',
  amountMinor: 20000,
  currency: 'USD',
  paidAt: '2026-03-02T10:00:00Z',
  method: 'card',
};

describe('Evenbooks M7a test provider: enablement', () => {
  it('is off unless OB_PAYMENTS_TEST_PROVIDER=true', () => {
    expect(testProviderEnabled({})).toBe(false);
    expect(testProviderEnabled({ OB_PAYMENTS_TEST_PROVIDER: 'false' })).toBe(
      false,
    );
    expect(
      testProviderEnabled({
        OB_PAYMENTS_TEST_PROVIDER: 'true',
        NODE_ENV: 'development',
      }),
    ).toBe(true);
  });

  it('is refused when NODE_ENV=production unless the demo flag is set', () => {
    const prod = { OB_PAYMENTS_TEST_PROVIDER: 'true', NODE_ENV: 'production' };
    expect(testProviderEnabled(prod)).toBe(false);
    expect(() => assertTestProviderAllowed(prod)).toThrow(/production/);
    const demo = { ...prod, OB_PAYMENTS_TEST_PROVIDER_ALLOW_PROD: 'true' };
    expect(testProviderEnabled(demo)).toBe(true);
    expect(() => assertTestProviderAllowed(demo)).not.toThrow();
    // Off in production is fine.
    expect(() =>
      assertTestProviderAllowed({ NODE_ENV: 'production' }),
    ).not.toThrow();
  });
});

describe('Evenbooks M7a test provider: HMAC-SHA256 signatures', () => {
  const now = new Date('2026-03-02T10:00:00Z');
  const provider = new TestPaymentProvider(
    { OB_PAYMENTS_TEST_PROVIDER: 'true', NODE_ENV: 'test' },
    SECRET,
    () => now,
  );

  it('verifies its own signed event and maps it to a provider event', () => {
    const { body, signature } = provider.signEvent(event);
    const parsed = provider.verifyWebhook(Buffer.from(body), {
      [TEST_SIGNATURE_HEADER]: signature,
    });
    expect(parsed).toEqual({
      eventId: 'evt_1',
      type: 'payment.succeeded',
      providerRef: 'tp_abc',
      amountMinor: 20000,
      currency: 'USD',
      paidAt: '2026-03-02T10:00:00Z',
      method: 'card',
      feeMinor: null,
    });
  });

  it('M7d: carries a processing fee and a refund attempt id through the signature', () => {
    const paid = provider.signEvent({ ...event, feeMinor: 320 });
    expect(
      provider.verifyWebhook(Buffer.from(paid.body), {
        [TEST_SIGNATURE_HEADER]: paid.signature,
      }),
    ).toMatchObject({ feeMinor: 320 });
    const refund = provider.signEvent({
      ...event,
      id: 'evt_r',
      type: 'refund.succeeded',
      refundId: 'tr_1',
      refundAttemptId: 'abcdef0123456789',
    });
    expect(
      provider.verifyWebhook(Buffer.from(refund.body), {
        [TEST_SIGNATURE_HEADER]: refund.signature,
      }),
    ).toMatchObject({ refundId: 'tr_1', refundAttemptId: 'abcdef0123456789' });
    // A provider-started refund (no attempt id) maps without one.
    const dashboard = provider.signEvent({
      ...event,
      id: 'evt_d',
      type: 'refund.succeeded',
      refundId: 'tr_2',
    });
    expect(
      provider.verifyWebhook(Buffer.from(dashboard.body), {
        [TEST_SIGNATURE_HEADER]: dashboard.signature,
      }),
    ).not.toHaveProperty('refundAttemptId');
  });

  it('rejects a tampered body', () => {
    const { body, signature } = provider.signEvent(event);
    const tampered = body.replace('20000', '90000');
    expect(() =>
      provider.verifyWebhook(Buffer.from(tampered), {
        [TEST_SIGNATURE_HEADER]: signature,
      }),
    ).toThrow();
  });

  it('rejects a missing or malformed signature', () => {
    const { body } = provider.signEvent(event);
    expect(() => provider.verifyWebhook(Buffer.from(body), {})).toThrow();
    expect(() =>
      provider.verifyWebhook(Buffer.from(body), {
        [TEST_SIGNATURE_HEADER]: 'garbage',
      }),
    ).toThrow();
  });

  it('rejects a signature made with another secret', () => {
    const other = new TestPaymentProvider(
      { OB_PAYMENTS_TEST_PROVIDER: 'true' },
      'another-secret',
      () => now,
    );
    const { body, signature } = other.signEvent(event);
    expect(() =>
      provider.verifyWebhook(Buffer.from(body), {
        [TEST_SIGNATURE_HEADER]: signature,
      }),
    ).toThrow();
  });

  it('rejects a stale timestamp outside the 5-minute window', () => {
    const past = new TestPaymentProvider(
      { OB_PAYMENTS_TEST_PROVIDER: 'true' },
      SECRET,
      () => new Date(now.getTime() - 6 * 60 * 1000),
    );
    const { body, signature } = past.signEvent(event);
    expect(() =>
      provider.verifyWebhook(Buffer.from(body), {
        [TEST_SIGNATURE_HEADER]: signature,
      }),
    ).toThrow(/timestamp/);
    const recent = new TestPaymentProvider(
      { OB_PAYMENTS_TEST_PROVIDER: 'true' },
      SECRET,
      () => new Date(now.getTime() - 4 * 60 * 1000),
    );
    const ok = recent.signEvent(event);
    expect(() =>
      provider.verifyWebhook(Buffer.from(ok.body), {
        [TEST_SIGNATURE_HEADER]: ok.signature,
      }),
    ).not.toThrow();
  });

  it('rejects events with an unknown type or a non-integer amount', () => {
    for (const bad of [
      { ...event, type: 'something.else' },
      { ...event, amountMinor: 1.5 },
      { ...event, providerRef: '' },
    ]) {
      const { body, signature } = provider.signEvent(bad as any);
      expect(() =>
        provider.verifyWebhook(Buffer.from(body), {
          [TEST_SIGNATURE_HEADER]: signature,
        }),
      ).toThrow();
    }
  });

  it('creates a checkout that redirects to the test checkout page', async () => {
    const c = await provider.createCheckout({
      intentRef: 'pi_1',
      amountMinor: 20000,
      currency: 'USD',
      methods: ['card'],
      description: 'INV-1',
      returnUrl: 'http://x/return',
      cancelUrl: 'http://x/cancel',
      metadata: {},
      checkoutBaseUrl: 'http://web',
    });
    expect(c.providerRef).toMatch(/^tp_[A-Za-z0-9_-]{20,}$/);
    expect(c.redirectUrl).toBe(`http://web/pay/test/${c.providerRef}`);
  });

  it('M7c: accepts a refund and completes it through a signed refund.succeeded event', async () => {
    const r = await provider.refund({
      providerRef: 'tp_abc',
      amountMinor: 20000,
      currency: 'USD',
      metadata: { ob_intent_ref: 'pub_1' },
      attemptId: 'a1',
    });
    expect(r.status).toBe('pending');
    expect(r.providerRefundId).toMatch(/^tr_[A-Za-z0-9_-]{10,}$/);
    const { body, signature } = provider.signEvent({
      ...event,
      id: 'evt_r1',
      type: 'refund.succeeded',
      refundId: r.providerRefundId,
    });
    const parsed = provider.verifyWebhook(Buffer.from(body), {
      [TEST_SIGNATURE_HEADER]: signature,
    });
    expect(parsed).toMatchObject({
      type: 'refund.succeeded',
      providerRef: 'tp_abc',
      amountMinor: 20000,
      refundId: r.providerRefundId,
    });
  });

  it('M7c: can fail a refund through a signed refund.failed event', () => {
    const { body, signature } = provider.signEvent({
      ...event,
      id: 'evt_rf1',
      type: 'refund.failed',
      refundId: 'tr_abc',
    });
    expect(
      provider.verifyWebhook(Buffer.from(body), {
        [TEST_SIGNATURE_HEADER]: signature,
      }),
    ).toMatchObject({
      eventId: 'evt_rf1',
      type: 'refund.failed',
      refundId: 'tr_abc',
    });
  });

  it('M7c: refuses a refund without a checkout reference or with a non-integer amount', async () => {
    await expect(
      provider.refund({
        providerRef: '',
        amountMinor: 100,
        currency: 'USD',
        metadata: {},
        attemptId: 'a1',
      }),
    ).rejects.toThrow();
    await expect(
      provider.refund({
        providerRef: 'tp_abc',
        amountMinor: 1.5,
        currency: 'USD',
        metadata: {},
        attemptId: 'a1',
      }),
    ).rejects.toThrow();
  });
});
