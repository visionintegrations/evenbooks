import {
  isRefundAccount,
  REFUND_ACCOUNT_INVALID,
  RefundAccountGuardSubscriber,
} from './RefundAccountGuard.subscriber';

/** A knex transaction stub whose `accounts` lookup returns the given row. */
const trxWith = (row: Record<string, unknown> | undefined) => {
  const builder: any = {
    where: jest.fn(() => builder),
    first: jest.fn(() => Promise.resolve(row)),
  };
  return jest.fn(() => builder) as any;
};

const accounts: Record<string, Record<string, unknown>> = {
  bank: { id: 1, accountType: 'bank', slug: 'bank-account' },
  cash: { id: 2, accountType: 'cash', slug: null },
  card: { id: 3, accountType: 'credit-card', slug: null },
  uf: { id: 4, accountType: 'other-current-asset', slug: 'undeposited-funds' },
  ufAsBank: { id: 5, accountType: 'bank', slug: 'undeposited-funds' },
  ar: { id: 6, accountType: 'accounts-receivable', slug: null },
  expense: { id: 7, accountType: 'expense', slug: null },
  fixed: { id: 8, accountType: 'fixed-asset', slug: null },
};

describe('RefundAccountGuard (P4 D6)', () => {
  const guard = new RefundAccountGuardSubscriber();

  it.each(['bank', 'cash', 'card'])('allows a %s account', (key) => {
    expect(isRefundAccount(accounts[key] as any)).toBe(true);
  });

  it.each(['uf', 'ufAsBank', 'ar', 'expense', 'fixed'])(
    'refuses a %s account',
    (key) => {
      expect(isRefundAccount(accounts[key] as any)).toBe(false);
    },
  );

  it('refuses a missing account', () => {
    expect(isRefundAccount(undefined)).toBe(false);
  });

  describe('credit-note refunds', () => {
    it.each(['uf', 'ar', 'expense', 'fixed'])(
      'refuses a refund from %s',
      async (key) => {
        await expect(
          guard.guardCreditNoteRefund({
            trx: trxWith(accounts[key]),
            creditNote: {} as any,
            newCreditNoteDTO: { fromAccountId: 9 } as any,
          }),
        ).rejects.toMatchObject({ errorType: REFUND_ACCOUNT_INVALID });
      },
    );

    it.each(['bank', 'cash', 'card'])(
      'allows a refund from %s',
      async (key) => {
        await expect(
          guard.guardCreditNoteRefund({
            trx: trxWith(accounts[key]),
            creditNote: {} as any,
            newCreditNoteDTO: { fromAccountId: 9 } as any,
          }),
        ).resolves.toBeUndefined();
      },
    );
  });

  describe('vendor-credit refunds', () => {
    it.each(['uf', 'ar', 'expense', 'fixed'])(
      'refuses a refund into %s',
      async (key) => {
        await expect(
          guard.guardVendorCreditRefund({
            trx: trxWith(accounts[key]),
            vendorCredit: {} as any,
            refundVendorCreditDTO: { depositAccountId: 9 } as any,
          }),
        ).rejects.toMatchObject({ errorType: REFUND_ACCOUNT_INVALID });
      },
    );

    it.each(['bank', 'cash'])('allows a refund into %s', async (key) => {
      await expect(
        guard.guardVendorCreditRefund({
          trx: trxWith(accounts[key]),
          vendorCredit: {} as any,
          refundVendorCreditDTO: { depositAccountId: 9 } as any,
        }),
      ).resolves.toBeUndefined();
    });
  });
});
