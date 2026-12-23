import { HttpStatus, Logger } from '@nestjs/common';
import { KnexTimeoutError } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PaymentSettlementService } from './PaymentSettlement.service';
import { RefundSettlementService } from './RefundSettlement.service';

/**
 * M7a review fixes: an unknown checkout reference must make the provider retry (non-2xx), the webhook
 * must never act without an organization user, and an engine refusal to post (closed period, etc.)
 * must leave a flagged event and a needs-review intent instead of a 500 the provider retries forever.
 */

type Call = { m: string; args: unknown[] };

/** A thenable query stub: every builder call is recorded and returns itself; awaiting resolves `result`. */
const chain = (
  result: unknown,
  calls: Call[],
  fail?: Record<string, Error>,
) => {
  const b: any = {};
  for (const m of [
    'findOne',
    'findById',
    'forUpdate',
    'where',
    'whereIn',
    'modify',
    'orderBy',
    'insert',
    'patch',
  ])
    b[m] = jest.fn((...args: unknown[]) => {
      calls.push({ m, args });
      if (fail?.[m]) {
        const err = fail[m];
        return {
          then: (_ok: any, ko: any) => Promise.reject(err).then(_ok, ko),
        };
      }
      return b;
    });
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const event = {
  eventId: 'evt_1',
  type: 'payment.succeeded',
  providerRef: 'ref_1',
  amountMinor: 10000,
  currency: 'USD',
  paidAt: '2026-01-10T10:00:00Z',
  method: 'card',
  feeMinor: null,
};

const intent = {
  id: 7,
  invoiceId: 3,
  customerId: 4,
  provider: 'test',
  publicRef: 'pubref_abcdefghijklmnop',
  amount: 100,
  currencyCode: 'USD',
  status: 'pending',
  paymentReceivedId: null,
  method: 'card',
};

/** M7d: the refund rows. `findOne` = the matched row; a plain list = confirmed refunds. */
const refundStub = (
  calls: Call[],
  opts: { row?: unknown; confirmed?: unknown[] } = {},
) => ({
  query: () => {
    const used = new Set<string>();
    const b: any = {};
    for (const m of [
      'findOne',
      'findById',
      'forUpdate',
      'where',
      'whereNot',
      'whereIn',
      'insertAndFetch',
      'patch',
    ])
      b[m] = jest.fn((...args: unknown[]) => {
        calls.push({ m, args });
        used.add(m);
        return b;
      });
    b.first = jest.fn(() => Promise.resolve(undefined));
    b.then = (ok: any, ko: any) => {
      const result = used.has('insertAndFetch')
        ? { id: 50, source: 'provider', status: 'pending' }
        : used.has('patch')
          ? 1
          : used.has('findOne')
            ? opts.row
            : (opts.confirmed ?? []);
      return Promise.resolve(result).then(ok, ko);
    };
    return b;
  },
});

const build = (opts: {
  route?: unknown;
  actAs?: jest.Mock;
  tenantQuery?: () => unknown;
  createPayment?: () => Promise<unknown>;
  /** M7c: the verified event (null = verified but not acted on). */
  event?: unknown;
  intent?: Record<string, unknown>;
  deposited?: boolean;
  voidDocument?: () => Promise<unknown>;
  eventFail?: Record<string, Error>;
  /** M7d: the refund row the event matches, and earlier confirmed refunds. */
  refundRow?: unknown;
  confirmed?: unknown[];
  /** The customer payment was deleted. */
  paymentGone?: boolean;
}) => {
  const refundCalls: Call[] = [];
  const invoiceCalls: Call[] = [];
  const ledger = { commit: jest.fn(() => Promise.resolve()) };
  const fees = { ensureFee: jest.fn(() => Promise.resolve('on_deposit')) };
  const eventCalls: Call[] = [];
  const intentCalls: Call[] = [];
  const trxs: number[] = [];
  const cls = { set: jest.fn() };
  const actAs = opts.actAs ?? jest.fn(() => Promise.resolve());
  const uow = {
    withTransaction: jest.fn(async (work: (t: unknown) => unknown) => {
      trxs.push(trxs.length + 1);
      // A callable trx, as knex's: trx('obBankDepositLines') is the A5 deposit lookup.
      const trx: any = jest.fn(() =>
        chain(opts.deposited ? { id: 1 } : undefined, []),
      );
      trx.trx = trxs.length;
      return work(trx);
    }),
  };
  const voids = {
    isVoided: jest.fn(() => Promise.resolve(false)),
    voidDocument: jest.fn(opts.voidDocument ?? (() => Promise.resolve({}))),
  };
  const theIntent = { ...intent, ...(opts.intent ?? {}) };
  const theEvent = 'event' in opts ? opts.event : event;
  const createPaymentReceived = {
    createPaymentReceived: jest.fn(
      opts.createPayment ?? (() => Promise.resolve({ id: 99 })),
    ),
  };
  const intentModel = (() => ({
    query: () => chain(theIntent, intentCalls),
  })) as any;
  const refunds = new RefundSettlementService(
    voids as any,
    { record: jest.fn(() => Promise.resolve()) } as any,
    ledger as any,
    { getClosingDate: () => Promise.resolve({ closingDate: null }) } as any,
    {
      getTenantMetadata: () =>
        Promise.resolve({ timezone: 'UTC', baseCurrency: 'USD' }),
    } as any,
    { get: () => 11 } as any,
    intentModel,
    (() =>
      refundStub(refundCalls, {
        row: opts.refundRow,
        confirmed: opts.confirmed,
      })) as any,
    (() => ({
      query: () => {
        const b: any = chain(
          opts.paymentGone
            ? undefined
            : {
                id: 99,
                amount: 100,
                customerId: 4,
                depositAccountId: 5,
                paymentDate: '2026-01-10',
                currencyCode: 'USD',
                paymentReceiveNo: 'PR-1',
                entries: [{ invoiceId: 3, paymentAmount: 100 }],
              },
          [],
        );
        b.withGraphFetched = () => b;
        return b;
      },
    })) as any,
    (() => ({
      query: () => chain({ id: 3, paymentAmount: 100 }, invoiceCalls),
    })) as any,
    (() => ({
      query: () => {
        const b: any = chain(
          [
            {
              accountId: 5,
              debit: 100,
              credit: 0,
              account: { accountType: 'cash', accountNormal: 'debit' },
            },
            {
              accountId: 20,
              debit: 0,
              credit: 100,
              account: {
                accountType: 'accounts-receivable',
                accountNormal: 'debit',
              },
            },
          ],
          [],
        );
        b.withGraphFetched = () => b;
        return b;
      },
    })) as any,
  );
  const s = new PaymentSettlementService(
    {
      enabled: () => ({ id: 'test', verifyWebhook: () => theEvent }),
    } as any,
    { depositAccountId: () => Promise.resolve(5) } as any,
    uow as any,
    cls as any,
    {
      getTenantMetadata: () =>
        Promise.resolve({ timezone: 'UTC', baseCurrency: 'USD' }),
    } as any,
    createPaymentReceived as any,
    { getClosingDate: () => Promise.resolve({ closingDate: null }) } as any,
    voids as any,
    { record: jest.fn(() => Promise.resolve()) } as any,
    refunds,
    fees as any,
    intentModel,
    (() => ({ query: () => chain(1, eventCalls, opts.eventFail) })) as any,
    (() => ({
      query: () => chain({ id: 3, dueAmount: 100, branchId: null }, []),
    })) as any,
    {
      query: () =>
        chain(
          'route' in opts
            ? opts.route
            : { tenantId: 1, intentId: intent.id, provider: 'test' },
          [],
        ),
    } as any,
    {
      query:
        opts.tenantQuery ??
        (() => chain({ id: 1, organizationId: 'org-1' }, [])),
    } as any,
    { actAs } as any,
    { hold: () => Promise.resolve(false) } as any,
  );
  return {
    s,
    actAs,
    uow,
    voids,
    eventCalls,
    intentCalls,
    refundCalls,
    invoiceCalls,
    ledger,
    fees,
    createPaymentReceived,
  };
};

const webhook = (s: PaymentSettlementService) =>
  s.handleWebhook('test', Buffer.from('{}'), {});

describe('PaymentSettlementService review fixes', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('an unknown checkout reference answers non-2xx (409) so the provider retries, logged at error', async () => {
    const { s } = build({ route: undefined });
    const err = await webhook(s).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(err.errorType).toBe('WEBHOOK_UNKNOWN_REF');
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it('acknowledges an event of a deleted company, logged at error with the event id', async () => {
    const { s, uow } = build({ tenantQuery: () => chain(undefined, []) });
    await expect(webhook(s)).resolves.toEqual({
      received: true,
      result: 'ignored',
    });
    expect(uow.withTransaction).not.toHaveBeenCalled();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringMatching(/ event \S+ is for the deleted company 1\./),
    );
  });

  it('does not acknowledge an event when the company cannot be read', async () => {
    const { s } = build({
      tenantQuery: () => ({
        findById: () => Promise.reject(new Error('no database')),
      }),
    });
    await expect(webhook(s)).rejects.toThrow('no database');
  });

  it('refuses to act when the organization has no active user', async () => {
    const { s, uow } = build({
      actAs: jest.fn().mockRejectedValue(new Error('no active user')),
    });
    await expect(webhook(s)).rejects.toThrow(/no active user/i);
    expect(uow.withTransaction).not.toHaveBeenCalled();
  });

  it('acts as a user of the company of the checkout', async () => {
    const { s, actAs } = build({});
    await webhook(s);
    expect(actAs).toHaveBeenCalledWith({ id: 1, organizationId: 'org-1' });
  });

  it('an engine refusal to post records a flagged event and a needs-review intent, and answers 2xx', async () => {
    const refused = new ServiceError(
      'TRANSACTIONS_DATE_LOCKED',
      'Transactions locked',
    );
    const { s, uow, eventCalls, intentCalls } = build({
      createPayment: () => Promise.reject(refused),
    });
    const out = await webhook(s);
    expect(out).toEqual({ received: true, result: 'flagged' });
    // The posting transaction rolled back; a second, small transaction records the outcome.
    expect(uow.withTransaction).toHaveBeenCalledTimes(2);
    const inserts = eventCalls.filter((c) => c.m === 'insert');
    expect(inserts).toHaveLength(2);
    expect(inserts[1].args[0]).toMatchObject({
      providerEventId: 'evt_1',
      intentId: intent.id,
      result: 'flagged',
    });
    expect((inserts[1].args[0] as any).error).toContain(
      'TRANSACTIONS_DATE_LOCKED',
    );
    const patches = intentCalls.filter((c) => c.m === 'patch');
    expect(patches[patches.length - 1].args[0]).toMatchObject({
      needsReview: true,
      reviewReason: 'posting_failed',
    });
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it.each([
    [
      'a deadlock',
      () => Object.assign(new Error('Deadlock'), { code: 'ER_LOCK_DEADLOCK' }),
    ],
    ['a lost connection', () => new Error('connection lost')],
    ['a Knex timeout', () => new KnexTimeoutError('operation timed out')],
  ])(
    '%s while posting rethrows (5xx, provider retries) without flagging',
    async (_label, makeError) => {
      const failure = makeError();
      const { s, uow, eventCalls, intentCalls } = build({
        createPayment: () => Promise.reject(failure),
      });
      await expect(webhook(s)).rejects.toBe(failure);
      expect(uow.withTransaction).toHaveBeenCalledTimes(1);
      expect(
        eventCalls.filter(
          (c) => c.m === 'insert' && (c.args[0] as any)?.result === 'flagged',
        ),
      ).toHaveLength(0);
      expect(
        intentCalls.filter(
          (c) => c.m === 'patch' && (c.args[0] as any)?.needsReview,
        ),
      ).toHaveLength(0);
    },
  );

  it('a non-engine failure (database down) still answers 500 so the provider retries', async () => {
    const { s } = build({});
    (s as any).settings.depositAccountId = () =>
      Promise.reject(new Error('connection lost'));
    await expect(webhook(s)).rejects.toThrow('connection lost');
  });

  describe('flagPostingFailure reports the real state (M7b follow-up)', () => {
    const flag = (s: PaymentSettlementService) =>
      (s as any).flagPostingFailure(
        'test',
        intent.id,
        event,
        'sha',
        new ServiceError('TRANSACTIONS_DATE_LOCKED', 'locked'),
      );

    it('an intent that already succeeded is not flagged and the outcome says ignored', async () => {
      const { s, eventCalls, intentCalls } = build({
        intent: { status: 'succeeded', paymentReceivedId: 99 },
      });
      const out = await flag(s);
      expect(out).toEqual({
        received: true,
        result: 'ignored',
        paymentReceivedId: 99,
      });
      expect(
        intentCalls.filter(
          (c) => c.m === 'patch' && (c.args[0] as any)?.needsReview,
        ),
      ).toHaveLength(0);
      // The event row records what really happened.
      const patches = eventCalls.filter((c) => c.m === 'patch');
      expect(patches[patches.length - 1]?.args[0]).toMatchObject({
        result: 'ignored',
      });
    });

    it('a duplicate event answers duplicate and does not touch the intent', async () => {
      const dup = Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
      const { s, intentCalls } = build({ eventFail: { insert: dup } });
      const out = await flag(s);
      expect(out).toEqual({ received: true, result: 'duplicate' });
      expect(intentCalls.filter((c) => c.m === 'patch')).toHaveLength(0);
    });

    it('an open intent is flagged for review', async () => {
      const { s, intentCalls } = build({});
      const out = await flag(s);
      expect(out).toEqual({ received: true, result: 'flagged' });
      const patches = intentCalls.filter((c) => c.m === 'patch');
      expect(patches[patches.length - 1].args[0]).toMatchObject({
        needsReview: true,
        reviewReason: 'posting_failed',
      });
    });
  });
});

describe('PaymentSettlementService M7c refunds', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const refundEvent = {
    ...event,
    eventId: 'evt_r1',
    type: 'refund.succeeded',
    method: null,
    refundId: 're_1',
  };
  const refunding = {
    status: 'refunding',
    paymentReceivedId: 99,
    receivedAmount: '100.000',
  };
  const lastPatch = (calls: Call[]) =>
    calls.filter((c) => c.m === 'patch').pop()?.args[0] as any;

  it('a verified event Evenbooks does not act on is acknowledged and touches nothing', async () => {
    const { s, uow } = build({ event: null });
    await expect(webhook(s)).resolves.toEqual({
      received: true,
      result: 'ignored',
    });
    expect(uow.withTransaction).not.toHaveBeenCalled();
  });

  it('a confirmed full refund voids the Payment Received in the same transaction', async () => {
    const { s, voids, intentCalls, uow } = build({
      event: refundEvent,
      intent: refunding,
    });
    const out = await webhook(s);
    expect(out).toEqual({
      received: true,
      result: 'posted',
      paymentReceivedId: 99,
    });
    expect(voids.voidDocument).toHaveBeenCalledTimes(1);
    const [descriptor, id, , trx] = voids.voidDocument.mock
      .calls[0] as unknown as [any, number, string, any];
    expect(descriptor.type).toBe('PaymentReceive');
    expect(id).toBe(99);
    expect(trx.trx).toBe(1);
    expect(uow.withTransaction).toHaveBeenCalledTimes(1);
    expect(lastPatch(intentCalls)).toMatchObject({
      status: 'refunded',
      providerRefundId: 're_1',
    });
  });

  it('a deposited payment is flagged, never voided', async () => {
    const { s, voids, intentCalls } = build({
      event: refundEvent,
      intent: refunding,
      deposited: true,
    });
    const out = await webhook(s);
    expect(out.result).toBe('flagged');
    expect(voids.voidDocument).not.toHaveBeenCalled();
    expect(lastPatch(intentCalls)).toMatchObject({
      status: 'refunded',
      needsReview: true,
      reviewReason: 'refund_deposited',
    });
  });

  it('M7d: a partial refund posts a balanced refund document and reopens the invoice by that amount', async () => {
    const { s, voids, intentCalls, refundCalls, invoiceCalls, ledger } = build({
      event: { ...refundEvent, amountMinor: 4000 },
      intent: refunding,
      refundRow: { id: 31, source: 'app', status: 'pending' },
    });
    expect((await webhook(s)).result).toBe('posted');
    expect(voids.voidDocument).not.toHaveBeenCalled();
    const entries = (ledger.commit.mock.calls[0] as any)[0].entries;
    const dr = entries.reduce((a: number, e: any) => a + e.debit, 0);
    const cr = entries.reduce((a: number, e: any) => a + e.credit, 0);
    expect(dr).toBe(40);
    expect(cr).toBe(40);
    expect(entries[0]).toMatchObject({
      accountId: 20,
      debit: 40,
      contactId: 4,
      transactionType: 'ObPaymentRefund',
      transactionId: 31,
    });
    expect(entries[1]).toMatchObject({ accountId: 5, credit: 40 });
    // No credit on the payment: the whole refund reopens the invoice.
    expect(lastPatch(invoiceCalls)).toEqual({ paymentAmount: 60 });
    expect(lastPatch(refundCalls)).toMatchObject({
      status: 'succeeded',
      kind: 'document',
      creditPart: '0.000',
      appliedPart: '40.000',
    });
    expect(lastPatch(intentCalls)).toMatchObject({
      refundedAmount: '40.000',
      status: 'succeeded',
    });
  });

  it.each([
    ['part of it', 2500],
    ['all of it', 10000],
  ])(
    'a held refund of %s waits while the day it would post on is refused',
    async (_name, amountMinor) => {
      const { s, voids, ledger } = build({ intent: refunding });
      const waits = new ServiceError('PAYMENT_DATED_IN_FUTURE', 'Waits.');
      const heldDate = jest.fn(() => Promise.reject(waits));
      const refund = { ...refundEvent, amountMinor } as any;
      await expect(
        s.settleEvent('test', 7, refund, 'sha', heldDate),
      ).rejects.toBe(waits);
      // Asked with the day of the payment, which a refund never goes before.
      expect(heldDate).toHaveBeenCalledWith(refund.paidAt, '2026-01-10');
      expect(voids.voidDocument).not.toHaveBeenCalled();
      expect(ledger.commit).not.toHaveBeenCalled();
    },
  );

  it('a held refund of a deleted payment is flagged, not tried forever', async () => {
    const { s } = build({
      intent: refunding,
      paymentGone: true,
      voidDocument: () =>
        Promise.reject(new ServiceError('DOCUMENT_NOT_FOUND', 'Not found.')),
    });
    const heldDate = jest.fn(() =>
      Promise.resolve({ date: '2026-02-03', originalDate: '2026-02-03' }),
    );
    const out = await s.settleEvent(
      'test',
      7,
      refundEvent as any,
      'sha',
      heldDate,
    );
    expect(out.result).toBe('flagged');
  });

  it('a held payment is posted on the day it is given', async () => {
    const { s, createPaymentReceived } = build({});
    await s.settleEvent('test', 7, event as any, 'sha', () =>
      Promise.resolve({ date: '2026-02-03', originalDate: '2026-01-10' }),
    );
    expect(createPaymentReceived.createPaymentReceived).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentDate: '2026-02-03',
        statement: expect.stringContaining('Paid on 2026-01-10; posted on'),
      }),
      expect.anything(),
    );
  });

  it('M7d: a second partial refund that reaches the received amount marks the intent refunded, never voids', async () => {
    const { s, voids, intentCalls } = build({
      event: { ...refundEvent, amountMinor: 6000 },
      intent: { ...refunding, refundedAmount: '40.000' },
      refundRow: { id: 32, source: 'app', status: 'pending' },
      confirmed: [{ id: 31, status: 'succeeded' }],
    });
    expect((await webhook(s)).result).toBe('posted');
    expect(voids.voidDocument).not.toHaveBeenCalled();
    expect(lastPatch(intentCalls)).toMatchObject({
      refundedAmount: '100.000',
      status: 'refunded',
    });
  });

  it('M7d: a refund over the refundable balance posts nothing and is flagged', async () => {
    const { s, voids, intentCalls, ledger } = build({
      event: { ...refundEvent, amountMinor: 20000 },
      intent: refunding,
    });
    expect((await webhook(s)).result).toBe('flagged');
    expect(voids.voidDocument).not.toHaveBeenCalled();
    expect(ledger.commit).not.toHaveBeenCalled();
    expect(lastPatch(intentCalls)).toMatchObject({
      refundedAmount: '0.000',
      needsReview: true,
      reviewReason: 'refund_amount_mismatch',
    });
  });

  it('M7d: a provider-started refund (no row) gets its own row and is settled', async () => {
    const { s, refundCalls } = build({
      event: { ...refundEvent, amountMinor: 3000, refundId: 're_dash' },
      intent: { ...refunding, status: 'succeeded' },
    });
    expect((await webhook(s)).result).toBe('posted');
    const inserted = refundCalls.find((c) => c.m === 'insertAndFetch')
      ?.args[0] as any;
    expect(inserted).toMatchObject({
      source: 'provider',
      providerRefundId: 're_dash',
      amount: '30.000',
    });
  });

  it('M7d: a refund id already settled is ignored', async () => {
    const { s, intentCalls } = build({
      event: refundEvent,
      intent: refunding,
      refundRow: { id: 31, status: 'succeeded' },
    });
    expect((await webhook(s)).result).toBe('ignored');
    expect(intentCalls.filter((c) => c.m === 'patch')).toHaveLength(0);
  });

  it('M7d: settles the fee after a payment.succeeded event, also on a duplicate delivery', async () => {
    const { s, fees } = build({});
    await webhook(s);
    expect(fees.ensureFee).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ feeMinor: null }),
    );
    const dup = Object.assign(new Error('Duplicate entry'), {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
    });
    (s as any).eventModel = () => ({
      query: () => chain(1, [], { insert: dup }),
    });
    expect((await webhook(s)).result).toBe('duplicate');
    expect(fees.ensureFee).toHaveBeenCalledTimes(2);
  });

  it('a repeat refund event after the refund is done changes nothing', async () => {
    const { s, voids, intentCalls } = build({
      event: refundEvent,
      intent: { ...refunding, status: 'refunded' },
    });
    expect((await webhook(s)).result).toBe('ignored');
    expect(voids.voidDocument).not.toHaveBeenCalled();
    expect(intentCalls.filter((c) => c.m === 'patch')).toHaveLength(0);
  });

  describe('a refund that fails after it was pending (refund.failed)', () => {
    const failedEvent = {
      ...refundEvent,
      eventId: 'evt_rf1',
      type: 'refund.failed',
    };
    const pendingRefund = { ...refunding, providerRefundId: 're_1' };

    it('puts the refunding intent back to succeeded, clears the refund and flags it refund_failed', async () => {
      const { s, voids, intentCalls, eventCalls } = build({
        event: failedEvent,
        intent: pendingRefund,
      });
      expect((await webhook(s)).result).toBe('flagged');
      expect(voids.voidDocument).not.toHaveBeenCalled();
      expect(lastPatch(intentCalls)).toEqual({
        status: 'succeeded',
        providerRefundId: null,
        refundRequestedAt: null,
        needsReview: true,
        reviewReason: 'refund_failed',
      });
      // Guarded: only a refunding intent is released.
      expect(intentCalls).toContainEqual({
        m: 'whereIn',
        args: ['status', ['refunding']],
      });
      expect(
        eventCalls.filter((c) => c.m === 'insert')[0].args[0],
      ).toMatchObject({ providerEventId: 'evt_rf1', type: 'refund.failed' });
      expect(lastPatch(eventCalls)).toMatchObject({ result: 'flagged' });
    });

    it.each([
      ['succeeded', { ...pendingRefund, status: 'succeeded' }],
      ['refunded', { ...pendingRefund, status: 'refunded' }],
      [
        'another refund attempt',
        { ...pendingRefund, providerRefundId: 're_2' },
      ],
    ])('is ignored on %s', async (_label, theIntent) => {
      const { s, intentCalls } = build({
        event: failedEvent,
        intent: theIntent,
      });
      expect((await webhook(s)).result).toBe('ignored');
      expect(intentCalls.filter((c) => c.m === 'patch')).toHaveLength(0);
    });

    it('M7d: matched by the attempt id when the refund id was never saved: no 409, the row fails', async () => {
      const { s, intentCalls, refundCalls } = build({
        event: { ...failedEvent, refundAttemptId: 'abc123' },
        intent: { ...pendingRefund, providerRefundId: null },
        refundRow: { id: 31, source: 'app', status: 'requested' },
      });
      expect((await webhook(s)).result).toBe('flagged');
      expect(lastPatch(refundCalls)).toMatchObject({
        status: 'failed',
        providerRefundId: 're_1',
      });
      expect(lastPatch(intentCalls)).toMatchObject({
        status: 'succeeded',
        reviewReason: 'refund_failed',
      });
    });

    it('an M7c attempt (no row) still waiting for its refund id is not claimed: 409 so the provider retries', async () => {
      const { s, intentCalls } = build({
        event: failedEvent,
        intent: { ...pendingRefund, providerRefundId: null },
      });
      const err = await webhook(s).catch((e) => e);
      expect(err).toBeInstanceOf(ServiceError);
      expect(err.errorType).toBe('WEBHOOK_REFUND_NOT_READY');
      expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
      // Thrown inside the claim transaction, so the claim row rolls back and a redelivery is
      // processed instead of being answered as a duplicate.
      expect(intentCalls.filter((c) => c.m === 'patch')).toHaveLength(0);
    });

    it('a duplicate delivery changes nothing', async () => {
      const { s, intentCalls } = build({
        event: failedEvent,
        intent: pendingRefund,
      });
      const dup = Object.assign(new Error('Duplicate entry'), {
        code: 'ER_DUP_ENTRY',
        errno: 1062,
      });
      (s as any).eventModel = () => ({
        query: () => chain(1, [], { insert: dup }),
      });
      expect((await webhook(s)).result).toBe('duplicate');
      expect(intentCalls.filter((c) => c.m === 'patch')).toHaveLength(0);
    });
  });

  it('a refused void (closed period) rolls back, then flags the refunded intent in a second transaction', async () => {
    const { s, uow, intentCalls, eventCalls } = build({
      event: refundEvent,
      intent: refunding,
      voidDocument: () =>
        Promise.reject(
          new ServiceError('TRANSACTIONS_DATE_LOCKED', 'Transactions locked'),
        ),
    });
    const out = await webhook(s);
    expect(out.result).toBe('flagged');
    expect(uow.withTransaction).toHaveBeenCalledTimes(2);
    expect(lastPatch(intentCalls)).toMatchObject({
      status: 'refunded',
      needsReview: true,
      reviewReason: 'refund_void_failed',
    });
    const flagged = eventCalls.filter((c) => c.m === 'insert').pop()
      ?.args[0] as any;
    expect(flagged).toMatchObject({ result: 'flagged' });
    expect(flagged.error).toContain('TRANSACTIONS_DATE_LOCKED');
  });
});
