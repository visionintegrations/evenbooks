import { matchTotalsEqual, moneyScale } from './matchTotals';

const out = (amount: number | string) => ({
  amount,
  transactionNormal: 'credit',
});
const into = (amount: number | string) => ({
  amount,
  transactionNormal: 'debit',
});

describe('C1 match totals', () => {
  it('uses the decimals of the currency, never fewer than the books keep', () => {
    expect(['USD', 'KWD', 'JPY', 'ANG', null].map(moneyScale)).toEqual([
      2, 3, 2, 2, 2,
    ]);
  });

  it('refuses a difference of one cent, in both directions', () => {
    expect(matchTotalsEqual([out(8.1)], [{ amount: -8.1 }])).toBe(true);
    expect(matchTotalsEqual([out(8.1)], [{ amount: -8.11 }])).toBe(false);
    expect(matchTotalsEqual([out(8.11)], [{ amount: -8.1 }])).toBe(false);
    expect(matchTotalsEqual([into(8.1)], [{ amount: -8.1 }])).toBe(false);
  });

  it('adds up without float noise', () => {
    expect(
      matchTotalsEqual([into(0.3)], [{ amount: 0.1 }, { amount: 0.2 }]),
    ).toBe(true);
    expect(
      matchTotalsEqual([into('100.00'), out(0.7)], [{ amount: '99.300' }]),
    ).toBe(true);
    // A calculated invoice total just under the half cent.
    expect(matchTotalsEqual([into(8.1 * 1.1 - 0.91)], [{ amount: 8 }])).toBe(
      true,
    );
  });

  it('compares three-decimal currencies to the third decimal', () => {
    const line = (amount: number) => [{ amount, currencyCode: 'KWD' }];
    expect(matchTotalsEqual([into(8.105)], line(8.105))).toBe(true);
    expect(matchTotalsEqual([into(8.105)], line(8.104))).toBe(false);
  });
});
