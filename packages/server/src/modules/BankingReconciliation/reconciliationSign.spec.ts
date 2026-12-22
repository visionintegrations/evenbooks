import { getReconciliationSupport } from './getReconciliationSupport';
import { reconciliationMovement } from './reconciliationSign';

describe('reconciliationMovement', () => {
  it('counts money in as an increase on a bank account', () => {
    expect(reconciliationMovement('bank', { debit: 30, credit: 0 })).toBe(30);
    expect(reconciliationMovement('bank', { debit: 0, credit: 30 })).toBe(-30);
  });

  it('counts a charge as an increase of the amount owed on a card', () => {
    expect(
      reconciliationMovement('credit-card', { debit: 0, credit: 30 }),
    ).toBe(30);
  });

  it('counts a payment or a credit as a decrease of the amount owed', () => {
    expect(
      reconciliationMovement('credit-card', { debit: 30, credit: 0 }),
    ).toBe(-30);
  });

  it('reads missing sides as zero and never returns negative zero', () => {
    expect(reconciliationMovement('credit-card', { debit: null })).toBe(0);
    expect(reconciliationMovement('credit-card', { debit: 5, credit: 5 })).toBe(
      0,
    );
  });
});

describe('getReconciliationSupport', () => {
  it.each([
    ['bank', 'USD', true],
    ['credit-card', 'USD', true],
    ['credit-card', 'EUR', false],
    ['cash', 'USD', false],
    ['accounts-payable', 'USD', false],
  ])('%s in %s: %s', (accountType, currencyCode, supported) => {
    expect(
      getReconciliationSupport({ accountType, currencyCode }, 'USD')
        .isSupported,
    ).toBe(supported);
  });
});
