import { Logger } from '@nestjs/common';
import { PaymentFeeService } from './PaymentFee.service';

/** Evenbooks M7d (D2-D5): processing fee documents. */

type Call = { m: string; args: unknown[] };

const chain = (result: unknown, calls: Call[]) => {
  const b: any = {};
  for (const m of [
    'findById',
    'findOne',
    'forUpdate',
    'where',
    'patch',
    'insertAndFetch',
    'withGraphFetched',
  ])
    b[m] = jest.fn((...args: unknown[]) => {
      calls.push({ m, args });
      return b;
    });
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const intent = {
  id: 7,
  provider: 'stripe',
  providerRef: 'cs_1',
  currencyCode: 'USD',
  status: 'succeeded',
  paymentReceivedId: 99,
  receivedAmount: '100.000',
  feeStatus: null,
};

const build = (opts: {
  intent?: Record<string, unknown>;
  depositAccountId?: number;
  existingFee?: unknown;
  lookupFee?: () => Promise<unknown>;
  commit?: () => Promise<unknown>;
}) => {
  const intentCalls: Call[] = [];
  const feeCalls: Call[] = [];
  const theIntent = { ...intent, ...(opts.intent ?? {}) };
  const ledger = { commit: jest.fn(opts.commit ?? (() => Promise.resolve())) };
  const provider = {
    id: 'stripe',
    lookupFee: jest.fn(opts.lookupFee ?? (() => Promise.resolve(null))),
  };
  const feeModel = () => ({
    query: () => {
      const b = chain(opts.existingFee, feeCalls);
      b.insertAndFetch = jest.fn((...args: unknown[]) => {
        feeCalls.push({ m: 'insertAndFetch', args });
        return Promise.resolve({ id: 41, ...(args[0] as object) });
      });
      return b;
    },
  });
  const s = new PaymentFeeService(
    { enabled: () => provider } as any,
    {
      feeAccount: () =>
        Promise.resolve({ id: 60, accountNormal: 'debit', name: 'Fees' }),
    } as any,
    { findAccount: () => Promise.resolve({ id: 1 }) } as any,
    ledger as any,
    { getClosingDate: () => Promise.resolve({ closingDate: null }) } as any,
    { withTransaction: (work: any) => work({}) } as any,
    { get: () => 11 } as any,
    (() => ({ query: () => chain(theIntent, intentCalls) })) as any,
    feeModel as any,
    (() => ({
      query: () =>
        chain(
          {
            id: 99,
            depositAccountId: opts.depositAccountId ?? 70,
            paymentDate: '2026-01-10',
            paymentReceiveNo: 'PR-1',
          },
          [],
        ),
    })) as any,
    (() => ({ query: () => chain([], []) })) as any,
    {} as any,
  );
  return { s, intentCalls, feeCalls, ledger, provider };
};

const patches = (calls: Call[]) =>
  calls.filter((c) => c.m === 'patch').map((c) => c.args[0] as any);

describe('PaymentFeeService (M7d)', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('posts one balanced fee document (Dr fee account / Cr the clearing account) dated the payment date', async () => {
    const { s, ledger, feeCalls, intentCalls } = build({});
    await expect(
      s.ensureFee(7, { feeMinor: 320, currency: 'USD' }),
    ).resolves.toBe('posted');
    const inserted = feeCalls.find((c) => c.m === 'insertAndFetch')
      ?.args[0] as any;
    expect(inserted).toMatchObject({
      intentId: 7,
      feeAccountId: 60,
      depositAccountId: 70,
      amount: '3.200',
      feeDate: '2026-01-10',
    });
    const entries = (ledger.commit.mock.calls[0] as any)[0].entries;
    expect(entries).toEqual([
      expect.objectContaining({
        accountId: 60,
        debit: 3.2,
        credit: 0,
        transactionType: 'ObPaymentFee',
        transactionId: 41,
        date: '2026-01-10',
      }),
      expect.objectContaining({ accountId: 70, debit: 0, credit: 3.2 }),
    ]);
    expect(patches(intentCalls).pop()).toEqual({
      feeStatus: 'posted',
      feeAmount: '3.200',
    });
  });

  it('is a no-op when the fee row already exists (a redelivered webhook)', async () => {
    const { s, ledger, feeCalls } = build({ existingFee: { id: 41 } });
    await s.ensureFee(7, { feeMinor: 320, currency: 'USD' });
    expect(ledger.commit).not.toHaveBeenCalled();
    expect(feeCalls.some((c) => c.m === 'insertAndFetch')).toBe(false);
  });

  it('skips an intent whose fee is already settled', async () => {
    const { s, ledger } = build({ intent: { feeStatus: 'posted' } });
    await expect(
      s.ensureFee(7, { feeMinor: 320, currency: 'USD' }),
    ).resolves.toBe('posted');
    expect(ledger.commit).not.toHaveBeenCalled();
  });

  it('leaves the fee to the bank deposit when the payment is in Undeposited Funds', async () => {
    const { s, ledger, intentCalls, provider } = build({ depositAccountId: 1 });
    await expect(
      s.ensureFee(7, { feeMinor: 320, currency: 'USD' }),
    ).resolves.toBe('on_deposit');
    expect(ledger.commit).not.toHaveBeenCalled();
    expect(provider.lookupFee).not.toHaveBeenCalled();
    expect(patches(intentCalls).pop()).toEqual({ feeStatus: 'on_deposit' });
  });

  it('asks the provider when the event carries no fee (Stripe), outside the transaction', async () => {
    const { s, provider, ledger } = build({
      lookupFee: () =>
        Promise.resolve({ feeMinor: 610, currency: 'USD', ref: 'txn_1' }),
    });
    await s.ensureFee(7, { feeMinor: null, currency: 'USD' });
    expect(provider.lookupFee).toHaveBeenCalledWith('cs_1');
    expect((ledger.commit.mock.calls[0] as any)[0].entries[0].debit).toBe(6.1);
  });

  it('records unknown when no fee can be found', async () => {
    const { s, ledger, intentCalls } = build({});
    await expect(
      s.ensureFee(7, { feeMinor: null, currency: 'USD' }),
    ).resolves.toBe('unknown');
    expect(ledger.commit).not.toHaveBeenCalled();
    expect(patches(intentCalls).pop()).toEqual({ feeStatus: 'unknown' });
  });

  it('a refused fee never undoes the payment: fee_status failed, nothing thrown', async () => {
    const { s, intentCalls } = build({
      commit: () => Promise.reject(new Error('period closed')),
    });
    await expect(
      s.ensureFee(7, { feeMinor: 320, currency: 'USD' }),
    ).resolves.toBe('failed');
    expect(patches(intentCalls).pop()).toEqual({ feeStatus: 'failed' });
  });
});
