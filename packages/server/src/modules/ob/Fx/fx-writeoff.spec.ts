import { normalizeLedgerEntries } from './LedgerBalanceGuard';
import { writeoffHomeAmount } from './fx-writeoff';

/**
 * Evenbooks P9b follow-up: the home amount of a bad-debt write-off is exact.
 * 100.00 x 1.234449995 = 123.4449995, which rounds to 123.44. The float
 * product (123.44499950000001) read to 6 decimals by the ledger guard first
 * becomes 123.445000 and then 123.45: one cent off.
 */
describe('writeoffHomeAmount', () => {
  const RATE = 1.234449995;

  it('rounds amount x rate exactly to cents at a 9-decimal rate (1-cent edge)', () => {
    expect(writeoffHomeAmount(100, RATE, 'USD')).toBe(123.44);
  });

  it('differs from what the float product posted before (regression guard)', () => {
    const entry: any = {
      debit: 100 * RATE,
      credit: 0,
      exchangeRate: RATE,
      transactionType: 'X',
      transactionId: 1,
    };
    const other: any = { ...entry, debit: 0, credit: 100 * RATE };
    normalizeLedgerEntries([entry, other], { homeCurrency: 'USD' });
    expect(entry.debit).toBe(123.45);
    expect(writeoffHomeAmount(100, RATE, 'USD')).not.toBe(entry.debit);
  });

  it('accepts the rate and amount as decimal strings', () => {
    expect(writeoffHomeAmount('100.00', '1.234449995', 'EUR')).toBe(123.44);
  });

  it('rounds half away from zero (10.05 x 1.5 = 15.075 -> 15.08)', () => {
    expect(writeoffHomeAmount(10.05, 1.5, 'USD')).toBe(15.08);
  });

  it('treats an unknown home currency as 2 decimals', () => {
    expect(writeoffHomeAmount(100, RATE, null)).toBe(123.44);
  });

  it('keeps a home-currency amount as is, to the milli', () => {
    expect(writeoffHomeAmount(12.345, 1, 'KWD')).toBe(12.345);
    expect(writeoffHomeAmount(0.1 + 0.2, null, 'USD')).toBe(0.3);
  });

  it('returns null for a foreign rate on a 3-decimal home currency', () => {
    expect(writeoffHomeAmount(100, RATE, 'KWD')).toBeNull();
  });
});
