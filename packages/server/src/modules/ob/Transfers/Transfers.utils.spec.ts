import { TransferError, validateTransfer } from './Transfers.utils';

const bank = {
  id: 1,
  active: true,
  accountType: 'bank',
  currencyCode: 'USD',
};
const savings = { ...bank, id: 2 };
const cash = { ...bank, id: 3, accountType: 'cash' };
const card = { ...bank, id: 4, accountType: 'credit-card' };
const expense = { ...bank, id: 5, accountType: 'expense' };

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const run = (over: Partial<Parameters<typeof validateTransfer>[0]>) =>
  codeOf(() =>
    validateTransfer({
      from: bank,
      to: savings,
      amount: 500,
      baseCurrency: 'USD',
      kind: 'transfer',
      ...over,
    }),
  );

describe('M8 P2 transfer guard', () => {
  it('accepts bank, cash and card on either side', () => {
    expect(run({})).toBeNull();
    expect(run({ from: cash, to: card })).toBeNull();
    expect(run({ from: card, to: bank })).toBeNull();
    expect(run({ amount: '0.01' })).toBeNull();
  });

  it('refuses the same account on both sides', () => {
    expect(run({ to: bank })).toBe(TransferError.TRANSFER_SAME_ACCOUNT);
  });

  it('refuses a zero, negative, sub-cent or non-numeric amount', () => {
    for (const amount of [0, -5, 10.001, 'abc', null, Infinity]) {
      expect(run({ amount: amount as any })).toBe(
        TransferError.TRANSFER_AMOUNT_INVALID,
      );
    }
  });

  it('refuses accounts outside bank, cash and credit card, missing or inactive', () => {
    expect(run({ from: expense })).toBe(
      TransferError.TRANSFER_FROM_ACCOUNT_INVALID,
    );
    expect(run({ from: null })).toBe(
      TransferError.TRANSFER_FROM_ACCOUNT_INVALID,
    );
    expect(run({ to: expense })).toBe(
      TransferError.TRANSFER_TO_ACCOUNT_INVALID,
    );
    expect(run({ to: { ...savings, active: false } })).toBe(
      TransferError.TRANSFER_TO_ACCOUNT_INVALID,
    );
  });

  it('refuses a foreign-currency account', () => {
    expect(run({ to: { ...savings, currencyCode: 'EUR' } })).toBe(
      TransferError.TRANSFER_CURRENCY_UNSUPPORTED,
    );
    expect(run({ from: { ...bank, currencyCode: 'CAD' } })).toBe(
      TransferError.TRANSFER_CURRENCY_UNSUPPORTED,
    );
  });

  it('pay down: to must be a credit card, from must be bank or cash', () => {
    expect(run({ kind: 'pay_down_credit_card', to: card })).toBeNull();
    expect(run({ kind: 'pay_down_credit_card', from: cash, to: card })).toBe(
      null,
    );
    expect(run({ kind: 'pay_down_credit_card', to: savings })).toBe(
      TransferError.TRANSFER_TO_ACCOUNT_INVALID,
    );
    expect(
      run({
        kind: 'pay_down_credit_card',
        from: { ...card, id: 9 },
        to: card,
      }),
    ).toBe(TransferError.TRANSFER_FROM_ACCOUNT_INVALID);
  });
});
