import { cashflowNormalOn } from './cashflowSides';

describe('cashflowNormalOn', () => {
  const transfer = {
    cashflowAccountId: 1,
    creditAccountId: 2,
    currencyCode: 'USD',
    isCashCredit: true,
    creditAccount: { currencyCode: 'USD' },
  };

  it('moves money opposite ways on the two accounts of a transfer', () => {
    expect(cashflowNormalOn(transfer, 1)).toBe('credit');
    expect(cashflowNormalOn(transfer, 2)).toBe('debit');
    const back = { ...transfer, isCashCredit: false };
    expect(cashflowNormalOn(back, 1)).toBe('debit');
    expect(cashflowNormalOn(back, 2)).toBe('credit');
  });

  it('is null for an account the transaction does not touch', () => {
    expect(cashflowNormalOn(transfer, 3)).toBeNull();
  });

  it('is null for a second account in another currency', () => {
    const fx = { ...transfer, creditAccount: { currencyCode: 'EUR' } };
    expect(cashflowNormalOn(fx, 1)).toBe('credit');
    expect(cashflowNormalOn(fx, 2)).toBeNull();
  });
});
