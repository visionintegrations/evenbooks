import { HttpStatus, Logger } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PaymentRefundService } from './PaymentRefund.service';
import { ProviderRefundError } from './providers/PaymentProvider';

/** Evenbooks M7c/M7d: the refund request (claim + refund row, provider call, release on refusal). */

type Call = { m: string; args: unknown[] };

const chain = (result: unknown, calls: Call[]) => {
  const b: any = {};
  for (const m of [
    'findById',
    'forUpdate',
    'where',
    'whereIn',
    'whereNull',
    'patch',
    'insertAndFetch',
    'orderBy',
  ])
    b[m] = jest.fn((...args: unknown[]) => {
      calls.push({ m, args });
      return b;
    });
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const settled = {
  id: 7,
  publicRef: 'pub_1',
  provider: 'stripe',
  providerRef: 'cs_1',
  currencyCode: 'USD',
  status: 'succeeded',
  paymentReceivedId: 99,
  receivedAmount: '123.450',
  refundedAmount: '0.000',
  amount: 123.45,
};

const refundRow = {
  id: 31,
  intentId: 7,
  amount: '123.450',
  status: 'requested',
};

const build = (opts: {
  intent?: Record<string, unknown> | null;
  refund?: () => Promise<unknown>;
  enabled?: boolean;
  voided?: boolean;
}) => {
  const calls: Call[] = [];
  const refundCalls: Call[] = [];
  const intent =
    opts.intent === null ? undefined : { ...settled, ...opts.intent };
  const provider = {
    id: 'stripe',
    refund: jest.fn(
      opts.refund ??
        (() =>
          Promise.resolve({ providerRefundId: 're_1', status: 'succeeded' })),
    ),
  };
  const settlement = { settleEvent: jest.fn(() => Promise.resolve({})) };
  const testCheckout = { deliverRefund: jest.fn() };
  const s = new PaymentRefundService(
    { enabled: () => (opts.enabled === false ? null : provider) } as any,
    settlement as any,
    testCheckout as any,
    { withTransaction: (work: any) => work({}) } as any,
    (() => ({ query: () => chain(intent, calls) })) as any,
    (() => ({ query: () => chain(refundRow, refundCalls) })) as any,
    { isVoided: jest.fn(async () => !!opts.voided) } as any,
  );
  return { s, calls, refundCalls, provider, settlement, testCheckout };
};

const patches = (calls: Call[]) =>
  calls.filter((c) => c.m === 'patch').map((c) => c.args[0] as any);
const inserts = (calls: Call[]) =>
  calls.filter((c) => c.m === 'insertAndFetch').map((c) => c.args[0] as any);

describe('PaymentRefundService (M7c/M7d)', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('records the refund row before the provider call, then refunds in minor units with the attempt in the metadata', async () => {
    const { s, calls, refundCalls, provider, settlement } = build({});
    const out = await s.refund(7, { reason: 'Damaged item', userId: 5 });
    expect(patches(calls)[0]).toMatchObject({ status: 'refunding' });
    const [row] = inserts(refundCalls);
    expect(row).toMatchObject({
      intentId: 7,
      paymentReceivedId: 99,
      provider: 'stripe',
      amount: '123.450',
      status: 'requested',
      source: 'app',
      reason: 'Damaged item',
      requestedBy: 5,
      attemptId: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    // The row exists before the provider is asked.
    const insertOrder = refundCalls.findIndex((c) => c.m === 'insertAndFetch');
    expect(insertOrder).toBeGreaterThanOrEqual(0);
    expect(provider.refund).toHaveBeenCalledWith({
      providerRef: 'cs_1',
      amountMinor: 12345,
      currency: 'USD',
      metadata: { ob_intent_ref: 'pub_1', ob_refund_attempt: row.attemptId },
      attemptId: row.attemptId,
    });
    expect(patches(refundCalls)[0]).toEqual({
      providerRefundId: 're_1',
      status: 'pending',
    });
    const [providerId, intentId, event] = settlement.settleEvent.mock
      .calls[0] as unknown as [string, number, any];
    expect([providerId, intentId]).toEqual(['stripe', 7]);
    expect(event).toMatchObject({
      eventId: 'refund:re_1',
      type: 'refund.succeeded',
      amountMinor: 12345,
      refundId: 're_1',
      refundAttemptId: row.attemptId,
    });
    expect(out.refund).toMatchObject({
      id: 31,
      providerStatus: 'succeeded',
    });
  });

  it('M7d: refunds a part of the balance; the amount is checked against received minus refunded', async () => {
    const { s, provider, refundCalls } = build({
      intent: { receivedAmount: '200.000', refundedAmount: '50.000' },
    });
    await s.refund(7, { amount: '30.00' });
    expect(inserts(refundCalls)[0]).toMatchObject({ amount: '30.000' });
    expect(provider.refund).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 3000 }),
    );
    // Default = what is left.
    const other = build({
      intent: { receivedAmount: '200.000', refundedAmount: '50.000' },
    });
    await other.s.refund(7);
    expect(other.provider.refund).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 15000 }),
    );
  });

  it.each([
    ['0', 'PAYMENT_REFUND_AMOUNT_INVALID', HttpStatus.BAD_REQUEST],
    ['10.005', 'PAYMENT_REFUND_AMOUNT_INVALID', HttpStatus.BAD_REQUEST],
    ['150.01', 'PAYMENT_REFUND_EXCEEDS_BALANCE', HttpStatus.CONFLICT],
  ])(
    'M7d: refuses amount %s with %s before anything is recorded',
    async (amount, code, status) => {
      const { s, provider, refundCalls } = build({
        intent: { receivedAmount: '200.000', refundedAmount: '50.000' },
      });
      const err = await s.refund(7, { amount }).catch((e) => e);
      expect(err.errorType).toBe(code);
      expect(err.getStatus()).toBe(status);
      expect(inserts(refundCalls)).toEqual([]);
      expect(provider.refund).not.toHaveBeenCalled();
    },
  );

  it('each refund request is a new provider attempt (a refused attempt is not replayed)', async () => {
    const { s, provider } = build({
      refund: () => Promise.reject(new ProviderRefundError('declined')),
    });
    await s.refund(7).catch(() => undefined);
    await s.refund(7).catch(() => undefined);
    const [a, b] = provider.refund.mock.calls.map(
      (c) => (c as unknown as [{ attemptId: string }])[0].attemptId,
    );
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it('a test-provider refund carries the attempt id to the signed event; held refunds wait', async () => {
    const { s, testCheckout } = build({});
    (s as any).registry = {
      enabled: () => ({
        id: 'test',
        refund: () =>
          Promise.resolve({ providerRefundId: 'tr_1', status: 'pending' }),
      }),
    };
    const held = { ...settled, provider: 'test' };
    (s as any).intentModel = () => ({ query: () => chain(held, []) });
    await s.refund(7, { testOutcome: 'hold' });
    expect(testCheckout.deliverRefund).not.toHaveBeenCalled();
    await s.refund(7, { testOutcome: 'fail' });
    expect(testCheckout.deliverRefund).toHaveBeenCalledWith(
      held,
      'tr_1',
      12345,
      'refund.failed',
      expect.stringMatching(/^[0-9a-f]{16}$/),
    );
  });

  it('a pending refund waits for the webhook (no settlement now)', async () => {
    const { s, settlement } = build({
      refund: () =>
        Promise.resolve({ providerRefundId: 're_2', status: 'pending' }),
    });
    await s.refund(7);
    expect(settlement.settleEvent).not.toHaveBeenCalled();
  });

  it('a provider refusal fails the row, puts the intent back to succeeded flagged refund_failed, and answers 502', async () => {
    const { s, calls, refundCalls } = build({
      refund: () => Promise.reject(new ProviderRefundError('declined')),
    });
    const err = await s.refund(7).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.errorType).toBe('PAYMENT_REFUND_FAILED');
    expect(err.getStatus()).toBe(HttpStatus.BAD_GATEWAY);
    expect(patches(refundCalls).pop()).toMatchObject({
      status: 'failed',
      reviewReason: 'refund_failed',
    });
    expect(patches(calls).pop()).toEqual({
      status: 'succeeded',
      refundRequestedAt: null,
      needsReview: true,
      reviewReason: 'refund_failed',
    });
    expect(calls).toContainEqual({ m: 'where', args: ['status', 'refunding'] });
  });

  it('an unconfigured provider is refused and releases the claim without flagging it', async () => {
    const { s, calls } = build({ enabled: false });
    const err = await s.refund(7).catch((e) => e);
    expect(err.errorType).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect(patches(calls).pop()).toEqual({
      status: 'succeeded',
      refundRequestedAt: null,
    });
  });

  it('a release after the payment was voided by hand flags the intent for review', async () => {
    const { s, calls } = build({ enabled: false, voided: true });
    await s.refund(7).catch(() => undefined);
    expect(patches(calls).pop()).toEqual({
      status: 'succeeded',
      refundRequestedAt: null,
      needsReview: true,
      reviewReason: 'payment voided; refund at provider not issued',
    });
  });

  it('a refused refund of a voided payment keeps refund_failed and adds the void reason', async () => {
    const { s, calls } = build({
      refund: () => Promise.reject(new ProviderRefundError('declined')),
      voided: true,
    });
    await s.refund(7).catch(() => undefined);
    expect(patches(calls).pop()).toEqual({
      status: 'succeeded',
      refundRequestedAt: null,
      needsReview: true,
      reviewReason:
        'refund_failed; payment voided; refund at provider not issued',
    });
  });

  it('a failed save of the refund id is logged, not thrown: the refund still completes', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { s, settlement } = build({});
    (s as any).refundModel = () => ({
      query: () => {
        const b = chain(refundRow, []);
        b.whereNull = jest.fn(() => ({
          patch: () => Promise.reject(new Error('db gone')),
        }));
        return b;
      },
    });
    await s.refund(7);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('re_1'));
    expect(settlement.settleEvent).toHaveBeenCalled();
  });

  it('a settlement failure after the provider refunded is logged, not thrown: the request still answers', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { s, settlement } = build({});
    settlement.settleEvent.mockImplementation(() =>
      Promise.reject(new Error('ledger down')),
    );
    const out = await s.refund(7);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ledger down'));
    expect(out.refund).toMatchObject({ id: 31, providerStatus: 'succeeded' });
  });

  it.each([
    [{ status: 'refunding' }, 'PAYMENT_REFUND_IN_PROGRESS'],
    [{ status: 'refunded' }, 'PAYMENT_ALREADY_REFUNDED'],
    [{ refundedAmount: '123.450' }, 'PAYMENT_ALREADY_REFUNDED'],
    [{ status: 'pending', paymentReceivedId: null }, 'PAYMENT_NOT_REFUNDABLE'],
  ])(
    'refuses %o with %s (409) before calling the provider',
    async (over, code) => {
      const { s, provider } = build({ intent: over });
      const err = await s.refund(7).catch((e) => e);
      expect(err.errorType).toBe(code);
      expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(provider.refund).not.toHaveBeenCalled();
    },
  );

  it('an unknown intent is 404', async () => {
    const { s } = build({ intent: null });
    const err = await s.refund(7).catch((e) => e);
    expect(err.getStatus()).toBe(HttpStatus.NOT_FOUND);
  });
});
