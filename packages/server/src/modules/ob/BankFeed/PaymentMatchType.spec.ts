import { BankFeedQueryService } from './BankFeedQuery.service';
import { MatchedPaymentGuardSubscriber } from './MatchedPaymentGuard.subscriber';
import {
  BillPaymentMatchType,
  PaymentReceivedMatchType,
} from './PaymentMatchType.service';
import { paymentBankAmount, paymentMatchError } from './PaymentMatchType.utils';

/** A thenable query stub: every builder call returns itself, awaiting it resolves `result`. */
const q = (result: unknown) => {
  const b: any = {};
  for (const m of [
    'findById',
    'where',
    'whereIn',
    'whereNotExists',
    'onBuild',
    'orderBy',
    'limit',
    'forUpdate',
  ])
    b[m] = jest.fn(() => b);
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const bank = { id: 10, slug: 'bank-account', currencyCode: 'USD' };
const held = { id: 12, slug: 'undeposited-funds', currencyCode: 'USD' };
const billPayment = {
  id: 7,
  amount: 25,
  currencyCode: 'USD',
  exchangeRate: 1,
  paymentAccountId: 10,
  paymentDate: '2026-12-01',
  paymentNumber: 'BP-7',
};
const received = {
  id: 8,
  amount: 40,
  currencyCode: 'USD',
  exchangeRate: 1,
  depositAccountId: 10,
  paymentDate: '2026-12-01',
  paymentReceiveNo: 'PMT-8',
};

const build = (
  Type: any,
  opts: { payment?: any; account?: any; matched?: any; lines?: any[] },
) => {
  const inserts: any[] = [];
  const payments: any[] = [];
  const paymentModel = () => ({
    query: () => {
      const b = q(opts.payment);
      payments.push(b);
      return b;
    },
  });
  const matchedModel = () => ({
    query: () => ({
      ...q(opts.matched),
      insert: async (row: any) => inserts.push(row),
    }),
  });
  const s = new Type(
    paymentModel,
    () => ({ query: () => q(opts.account ?? bank) }),
    matchedModel,
    () => ({ query: () => q(opts.lines ?? []) }),
    { baseCurrency: async () => 'USD' },
  );
  return { s, inserts, payments };
};

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: any) => e.errorType,
  );

describe('C1 payment match rules', () => {
  it('needs the own account and the own direction, once', () => {
    const out = { accountId: 10, direction: 'out' as const };
    const line = (accountId: number, amount: number) => [{ accountId, amount }];
    expect(paymentMatchError(out, false, line(10, -25))).toBeNull();
    expect(paymentMatchError(out, false, line(10, 25))).toBe(
      'BANK_FEED_MATCH_ACCOUNT_MISMATCH',
    );
    expect(paymentMatchError(out, false, line(11, -25))).toBe(
      'BANK_FEED_MATCH_ACCOUNT_MISMATCH',
    );
    expect(paymentMatchError(out, true, line(10, -25))).toBe(
      'BANK_FEED_MATCH_ALREADY_MATCHED',
    );
  });

  it('compares in the bank account currency', () => {
    const eur = { amount: 100, currencyCode: 'EUR', exchangeRate: 1.08765 };
    expect(paymentBankAmount(eur, 'EUR', 'USD')).toBe(100);
    expect(paymentBankAmount(eur, 'USD', 'USD')).toBe(108.77);
    expect(paymentBankAmount(eur, 'GBP', 'USD')).toBeNull();
    const kwd = { amount: 8.105, currencyCode: 'KWD', exchangeRate: 1 };
    expect(paymentBankAmount(kwd, 'KWD', 'KWD')).toBe(8.105);
  });
});

describe('C1 payment match types', () => {
  it('links a bill payment under the type the delete guards look up', async () => {
    const { s, inserts, payments } = build(BillPaymentMatchType, {
      payment: billPayment,
      lines: [{ id: 1, accountId: 10, amount: -25 }],
    });
    await s.createMatchedTransaction(
      [1],
      { referenceType: 'bill_payment', referenceId: 7 },
      {},
    );
    expect(inserts).toEqual([
      {
        uncategorizedTransactionId: 1,
        referenceType: 'BillPayment',
        referenceId: 7,
      },
    ]);
    expect(payments[0].forUpdate).toHaveBeenCalled();
  });

  it('refuses a second match, another account and a missing payment', async () => {
    const dto = { referenceType: 'PaymentReceive', referenceId: 8 };
    const run = async (opts: any) => {
      const t = build(PaymentReceivedMatchType, opts);
      const code = await codeOf(t.s.createMatchedTransaction([1], dto, {}));
      expect(t.inserts).toEqual([]);
      return code;
    };
    const lines = [{ id: 1, accountId: 10, amount: 40 }];
    expect(await run({ payment: received, matched: { id: 3 }, lines })).toBe(
      'BANK_FEED_MATCH_ALREADY_MATCHED',
    );
    expect(
      await run({
        payment: received,
        lines: [{ id: 1, accountId: 11, amount: 40 }],
      }),
    ).toBe('BANK_FEED_MATCH_ACCOUNT_MISMATCH');
    expect(await run({ payment: undefined, lines })).toBe(
      'BANK_FEED_MATCH_ACCOUNT_MISMATCH',
    );
  });

  it('never offers or accepts a payment held in Undeposited Funds', async () => {
    const { s } = build(PaymentReceivedMatchType, {
      payment: received,
      account: held,
    });
    expect(await s.getMatchedTransactions({ accountId: 12 })).toEqual([]);
    expect(await s.getMatchedTransaction(8)).toBeNull();
  });

  it('gives the engine a signed direction and the number', async () => {
    const { s } = build(BillPaymentMatchType, { payment: billPayment });
    expect(await s.getMatchedTransaction(7)).toMatchObject({
      amount: 25,
      transactionNormal: 'credit',
      transactionType: 'BillPayment',
      transactionNo: 'BP-7',
      date: '2026-12-01',
    });
  });
});

describe('C1 match candidates', () => {
  it('offers a money-out line its bill payment as a perfect match', async () => {
    const candidate = { transactionId: 7, amount: 25, date: '2026-12-01' };
    const none = { getMatchedTransactions: jest.fn(async () => []) };
    const bills = { getMatchedTransactions: jest.fn(async () => [candidate]) };
    const line = { id: 1, accountId: 10, amount: -25, date: '2026-12-01' };
    const s = new (BankFeedQueryService as any)(
      null,
      { getMatchedTransactions: async () => ({}) },
      none,
      none,
      bills,
      none,
      null,
      () => ({ query: () => q(line) }),
    );
    expect((await s.matches(1)).perfectMatches).toEqual([candidate]);
    expect(bills.getMatchedTransactions).toHaveBeenCalledWith({
      accountId: 10,
      aroundDate: '2026-12-01',
    });
    expect(none.getMatchedTransactions).not.toHaveBeenCalled();
  });
});

describe('C1 matched payment guard', () => {
  const guard = (matched: unknown) =>
    new MatchedPaymentGuardSubscriber((() => ({
      query: () => ({ findOne: async () => matched }),
    })) as any);
  const edit = (matched: unknown, patch: object) =>
    codeOf(
      guard(matched).guardBillPaymentEdited({
        oldBillPayment: billPayment,
        billPayment: { ...billPayment, ...patch },
      } as any),
    );

  it('refuses amount, account and date edits of a matched payment only', async () => {
    for (const patch of [
      { amount: 26 },
      { paymentAccountId: 11 },
      { paymentDate: '2026-12-02' },
    ]) {
      expect(await edit({ id: 1 }, patch)).toBe('DOCUMENT_MATCHED_TO_BANK');
      expect(await edit(undefined, patch)).toBeNull();
    }
    expect(await edit({ id: 1 }, { statement: 'memo' })).toBeNull();
  });

  it('covers customer payments', async () => {
    expect(
      await codeOf(
        guard({ id: 1 }).guardPaymentReceivedEdited({
          oldPaymentReceive: received,
          paymentReceive: { ...received, depositAccountId: 12 },
        } as any),
      ),
    ).toBe('DOCUMENT_MATCHED_TO_BANK');
  });

  it('covers expenses', async () => {
    const expense = {
      id: 9,
      totalAmount: 30,
      currencyCode: 'USD',
      exchangeRate: 1,
      paymentAccountId: 10,
      paymentDate: '2026-12-01',
    };
    const editExpense = (matched: unknown, patch: object) =>
      codeOf(
        guard(matched).guardExpenseEdited({
          oldExpense: expense,
          expense: { ...expense, ...patch },
        } as any),
      );
    for (const patch of [
      { totalAmount: 31 },
      { paymentAccountId: 11 },
      { paymentDate: '2026-12-02' },
    ]) {
      expect(await editExpense({ id: 1 }, patch)).toBe(
        'DOCUMENT_MATCHED_TO_BANK',
      );
      expect(await editExpense(undefined, patch)).toBeNull();
    }
    expect(await editExpense({ id: 1 }, { description: 'memo' })).toBeNull();
  });

  it('refuses duplicates and an invoice with a payment already applied to it', async () => {
    const trx: any = () => ({
      whereIn: () => ({
        select: async () => [{ paymentReceiveId: 8, invoiceId: 3 }],
      }),
    });
    const pay = { referenceType: 'PaymentReceive', referenceId: 8 };
    const run = (matchedTransactions: any[]) =>
      codeOf(
        guard(null).guardMatchSelection({ matchedTransactions, trx } as any),
      );
    expect(await run([pay, pay])).toBe('BANK_FEED_MATCH_DUPLICATE');
    expect(
      await run([pay, { referenceType: 'SaleInvoice', referenceId: 3 }]),
    ).toBe('BANK_FEED_MATCH_PAYMENT_OF_DOCUMENT');
    expect(await run([pay])).toBeNull();
  });
});
