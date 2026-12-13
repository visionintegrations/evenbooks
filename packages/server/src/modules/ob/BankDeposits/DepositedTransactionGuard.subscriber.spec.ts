import { DepositedTransactionGuardSubscriber } from './DepositedTransactionGuard.subscriber';
import { BankDepositError } from './BankDeposits.utils';

/** A model proxy whose query() resolves findOne/findById to fixed rows. */
const proxy = (rows: { findOne?: any; findById?: any }) => () =>
  ({
    query: () => {
      const q: any = {
        findOne: () => Promise.resolve(rows.findOne ?? undefined),
        findById: () => q,
        withGraphFetched: () => q,
        then: (res: any, rej: any) =>
          Promise.resolve(rows.findById ?? undefined).then(res, rej),
      };
      return q;
    },
  }) as any;

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const line = { depositId: 5, accountId: 2, amount: 300 };

describe('A5 DepositedTransactionGuardSubscriber', () => {
  it('blocks deleting a deposited payment', async () => {
    const s = new DepositedTransactionGuardSubscriber(
      proxy({ findOne: line }),
      proxy({}),
      proxy({}),
      proxy({ findById: { depositDate: '2026-12-31' } }),
    );
    expect(
      await codeOf(
        s.guardPaymentDeleting({
          oldPaymentReceive: { id: 1 } as any,
          trx: null,
        }),
      ),
    ).toBe(BankDepositError.TRANSACTION_DEPOSITED);
  });

  it('allows deleting a payment not in a deposit', async () => {
    const s = new DepositedTransactionGuardSubscriber(
      proxy({}),
      proxy({}),
      proxy({}),
      proxy({ findById: { depositDate: '2026-12-31' } }),
    );
    expect(
      await codeOf(
        s.guardPaymentDeleting({
          oldPaymentReceive: { id: 1 } as any,
          trx: null,
        }),
      ),
    ).toBeNull();
  });

  it('blocks an edit that changes a deposited payment amount', async () => {
    const s = new DepositedTransactionGuardSubscriber(
      proxy({ findOne: line }),
      proxy({ findById: { id: 1, depositAccountId: 2, localAmount: 250 } }),
      proxy({}),
      proxy({ findById: { depositDate: '2026-12-31' } }),
    );
    expect(
      await codeOf(s.guardPaymentEdited({ paymentReceiveId: 1 } as any)),
    ).toBe(BankDepositError.TRANSACTION_DEPOSITED);
  });

  it('allows an edit that keeps account and amount (e.g. applying credit)', async () => {
    const s = new DepositedTransactionGuardSubscriber(
      proxy({ findOne: line }),
      proxy({ findById: { id: 1, depositAccountId: 2, localAmount: 300 } }),
      proxy({}),
      proxy({ findById: { depositDate: '2026-12-31' } }),
    );
    expect(
      await codeOf(s.guardPaymentEdited({ paymentReceiveId: 1 } as any)),
    ).toBeNull();
  });

  it('blocks moving a deposited payment after its deposit date', async () => {
    const s = new DepositedTransactionGuardSubscriber(
      proxy({ findOne: line }),
      proxy({
        findById: {
          id: 1,
          depositAccountId: 2,
          localAmount: 300,
          paymentDate: '2027-01-02',
        },
      }),
      proxy({}),
      proxy({ findById: { depositDate: '2026-12-31' } }),
    );
    expect(
      await codeOf(s.guardPaymentEdited({ paymentReceiveId: 1 } as any)),
    ).toBe(BankDepositError.TRANSACTION_DEPOSITED);
  });

  it('blocks deleting a deposited sales receipt and moving it out of UF', async () => {
    const s = new DepositedTransactionGuardSubscriber(
      proxy({ findOne: line }),
      proxy({}),
      proxy({
        findById: {
          id: 3,
          closedAt: '2026-12-01',
          depositAccountId: 9,
          totalLocal: 300,
        },
      }),
      proxy({ findById: { depositDate: '2026-12-31' } }),
    );
    expect(
      await codeOf(
        s.guardReceiptDeleting({ oldSaleReceipt: { id: 3 } as any } as any),
      ),
    ).toBe(BankDepositError.TRANSACTION_DEPOSITED);
    expect(
      await codeOf(s.guardReceiptEdited({ saleReceipt: { id: 3 } } as any)),
    ).toBe(BankDepositError.TRANSACTION_DEPOSITED);
  });

  it('enforces payment amount rules on create', () => {
    const s = new DepositedTransactionGuardSubscriber(
      proxy({}),
      proxy({}),
      proxy({}),
      proxy({ findById: { depositDate: '2026-12-31' } }),
    );
    expect(() =>
      s.validateCreate({ paymentReceiveDTO: { entries: [] } } as any),
    ).toThrow();
    expect(() =>
      s.validateCreate({
        paymentReceiveDTO: { amount: 100, entries: [] },
      } as any),
    ).not.toThrow();
  });
});
