import { normalizeLedgerEntries } from '@/modules/ob/Fx/LedgerBalanceGuard';
import { BankDepositsService } from './BankDeposits.service';
import { buildBankDepositEntries } from './BankDeposits.utils';

/**
 * Evenbooks M8-FX slice 3 review: a selected item leaves Undeposited Funds at
 * exactly the home amount its own posting put there (read from the ledger),
 * never a float product such as payment.localAmount.
 */
const UF = 2;
const RATE = 1.1234471;

/** A chainable, thenable query that resolves to `result`. */
const query = (result: any) => {
  const q: any = {};
  for (const m of [
    'findById',
    'forUpdate',
    'withGraphFetched',
    'where',
    'whereIn',
    'whereNull',
    'whereNotNull',
    'orWhere',
    'select',
  ]) {
    q[m] = (arg: any) => {
      if (typeof arg === 'function') arg(q);
      return q;
    };
  }
  q.first = () => Promise.resolve(undefined);
  q.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej);
  return q;
};

/** The payment's own GL as upstream builds it (amount x rate, float), rounded by the guard. */
const paymentPosting = () => {
  const common = {
    transactionType: 'PaymentReceive',
    transactionId: 7,
    currencyCode: 'EUR',
    exchangeRate: RATE,
    date: '2026-12-01',
  };
  const entries = [
    { ...common, accountId: UF, debit: 100 * RATE, credit: 0, index: 1 },
    { ...common, accountId: 30, debit: 0, credit: 100 * RATE, index: 2 },
  ] as any[];
  normalizeLedgerEntries(entries, { homeCurrency: 'USD' });
  return entries;
};

const setup = (doc: any, postedRows: any[]) => {
  const svc = new BankDepositsService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    (() => ({ query: () => query(null) })) as any,
    (() => ({ query: () => query(null) })) as any,
    (() => ({ query: () => query([]) })) as any,
    (() => ({ query: () => query(doc) })) as any,
    (() => ({ query: () => query(doc) })) as any,
    (() => ({ query: () => query(null) })) as any,
    (() => ({ query: () => query(postedRows) })) as any,
    {} as any,
  );
  const trx: any = () => query([]);
  return (type: string) =>
    (svc as any).loadItems([{ type, id: 7 }], UF, trx, {
      depositCurrency: 'EUR',
      home: 'USD',
    });
};

describe('M8-FX deposit items leave Undeposited Funds at their posted home amount', () => {
  it('100.00 EUR payment @1.1234471: the deposit takes exactly what the payment posted', async () => {
    const posted = paymentPosting();
    const ufRow = posted.find((e) => e.accountId === UF);
    expect(ufRow.debit).toBe(112.34);
    const payment = {
      id: 7,
      depositAccountId: UF,
      amount: 100,
      exchangeRate: RATE,
      localAmount: 100 * RATE, // 112.34471
      currencyCode: 'EUR',
      paymentDate: '2026-12-01',
      customerId: 1,
    };
    const rows = [{ referenceId: 7, debit: ufRow.debit, credit: 0 }];
    const [item] = await setup(payment, rows)('payment_received');
    expect(item.amount).toBe(100);
    expect(item.homeAmount).toBe(112.34);

    const deposit = buildBankDepositEntries(
      {
        id: 3,
        depositAccountId: 1,
        depositDate: '2026-12-15',
        currencyCode: 'EUR',
        exchangeRate: '1.15',
        foreign: true,
        total: 100,
        cashBackAmount: 0,
      } as any,
      [{ index: 1, type: 'payment_received', accountId: UF, ...item }] as any,
      {},
    );
    normalizeLedgerEntries(deposit, { homeCurrency: 'USD' });
    const cents = (es: any[]) =>
      es
        .filter((e) => e.accountId === UF)
        .reduce(
          (s, e) => s + Math.round(e.debit * 100) - Math.round(e.credit * 100),
          0,
        );
    expect(cents(posted) + cents(deposit)).toBe(0);
    expect(
      deposit.reduce(
        (s, e) => s + Math.round(e.debit * 100) - Math.round(e.credit * 100),
        0,
      ),
    ).toBe(0);
  });

  it('a sales receipt likewise takes its posted home amount', async () => {
    const receipt = {
      id: 7,
      depositAccountId: UF,
      closedAt: '2026-12-01',
      total: 100,
      exchangeRate: RATE,
      totalLocal: 100 * RATE,
      currencyCode: 'EUR',
      receiptDate: '2026-12-01',
      customerId: 1,
      entries: [],
    };
    const rows = [{ referenceId: 7, debit: 112.34, credit: 0 }];
    const [item] = await setup(receipt, rows)('sale_receipt');
    expect(item.amount).toBe(100);
    expect(item.homeAmount).toBe(112.34);
  });

  it('without posted rows it falls back to round(amount x rate), exact', async () => {
    const payment = {
      id: 7,
      depositAccountId: UF,
      amount: 100,
      exchangeRate: RATE,
      localAmount: 100 * RATE,
      currencyCode: 'EUR',
      paymentDate: '2026-12-01',
      customerId: 1,
    };
    const [item] = await setup(payment, [])('payment_received');
    expect(item.homeAmount).toBe(112.34);
  });
});

describe('M8-FX Undeposited Funds list shows the posted home amount', () => {
  it('a 100.00 EUR payment @1.1234471 is listed at 112.34, not 112.345', async () => {
    const { UndepositedFundsService } = await import(
      './UndepositedFunds.service'
    );
    const payment = {
      id: 7,
      depositAccountId: UF,
      amount: 100,
      exchangeRate: RATE,
      localAmount: 100 * RATE,
      currencyCode: 'EUR',
      paymentDate: '2026-12-01',
      customerId: 1,
    };
    const knexStub: any = () => query([]);
    const service = new UndepositedFundsService(
      {} as any,
      (() => ({ query: () => ({ findOne: async () => ({ id: UF }) }) })) as any,
      (() => ({
        query: () =>
          query([
            {
              referenceType: 'PaymentReceive',
              referenceId: 7,
              debit: 112.34,
              credit: 0,
            },
          ]),
      })) as any,
      (() => ({ query: () => query([payment]), knex: () => knexStub })) as any,
      (() => ({ query: () => query([]) })) as any,
      (() => ({ query: () => query([]) })) as any,
    );
    const items = await service.getItems();
    expect(items).toEqual([
      expect.objectContaining({
        type: 'payment_received',
        id: 7,
        amount: 112.34,
      }),
    ]);
  });
});
