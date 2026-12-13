import { describe, expect, it } from 'vitest';
import {
  computeInvoiceTotals,
  formatMoney,
  isSubCent,
  lineAmount,
  parseMoney,
  rateFromAmount,
  roundHalfAway,
} from './money';

describe('roundHalfAway', () => {
  it('rounds halves away from zero, unlike Math.round', () => {
    expect(roundHalfAway(2.5)).toBe(3);
    expect(roundHalfAway(-2.5)).toBe(-3);
    expect(roundHalfAway(2.4999)).toBe(2);
  });
});

describe('parseMoney', () => {
  it.each([
    ['1,234.56', 123456],
    ['$12', 1200],
    ['(12.00)', -1200],
    ['-0.5', -50],
    ['1.005', 101],
    ['.99', 99],
  ])('parses %s', (input, cents) => expect(parseMoney(input)).toBe(cents));

  it('rejects junk', () => {
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('1.2.3')).toBeNull();
    expect(parseMoney('1-2')).toBeNull();
    expect(parseMoney('12-')).toBeNull();
    expect(parseMoney('--12')).toBeNull();
    expect(parseMoney('-(12)')).toBeNull();
  });
});

describe('formatMoney', () => {
  it('formats cents with grouping and two decimals', () => {
    expect(formatMoney(123456)).toBe('1,234.56');
    expect(formatMoney(123456, { symbol: true })).toBe('$1,234.56');
  });
  it('supports the report negative styles', () => {
    expect(formatMoney(-1000, { negative: 'parens' })).toBe('(10.00)');
    expect(formatMoney(-1000, { negative: 'trailing' })).toBe('10.00-');
    expect(formatMoney(-1000)).toBe('-10.00');
  });
  it('divides by 1000 and drops cents', () => {
    expect(formatMoney(4_918_640, { thousands: true })).toBe('49.2K');
    expect(formatMoney(4_918_640, { withoutCents: true })).toBe('49,186');
  });
  it('never shows a minus on a value that rounds to zero', () => {
    expect(formatMoney(-4, { withoutCents: true })).toBe('0');
  });
});

describe('line math', () => {
  it('qty × rate rounds per line', () => {
    expect(lineAmount(3, 333.333)).toBe(1000);
    expect(lineAmount(120, 325)).toBe(39000);
  });
  it('editing the amount back-computes the rate', () => {
    expect(rateFromAmount(1000, 4)).toBe(250);
  });
});

describe('computeInvoiceTotals', () => {
  it('follows the QBO totals order with discount before tax', () => {
    const t = computeInvoiceTotals({
      lines: [
        { amount: 85_000, taxable: true },
        { amount: 39_000, taxable: true },
        { amount: 52_000, taxable: false },
      ],
      discount: { kind: 'percent', value: 5 },
      taxRatePercent: 7.25,
    });
    expect(t.subtotal).toBe(176_000);
    expect(t.discount).toBe(8_800);
    // Discount spread over taxable lines: 8,800 × 124,000 / 176,000 = 6,200
    expect(t.taxableSubtotal).toBe(117_800);
    expect(t.tax).toBe(8_541); // 117,800 × 7.25% = 8,540.5 → 8,541
    expect(t.total).toBe(176_000 - 8_800 + 8_541);
    expect(t.balanceDue).toBe(t.total);
  });

  it('ignores subtotal rows and clamps the discount to the subtotal', () => {
    const t = computeInvoiceTotals({
      lines: [
        { amount: 1_000, taxable: false },
        { amount: 999_999, taxable: false, isSubtotal: true },
      ],
      discount: { kind: 'value', value: 5_000 },
      taxRatePercent: 0,
    });
    expect(t.subtotal).toBe(1_000);
    expect(t.discount).toBe(1_000);
    expect(t.total).toBe(0);
  });

  it('subtracts a deposit from the balance due', () => {
    const t = computeInvoiceTotals({
      lines: [{ amount: 10_000, taxable: false }],
      discount: { kind: 'percent', value: 0 },
      taxRatePercent: 0,
      deposit: 2_500,
    });
    expect(t.balanceDue).toBe(7_500);
  });
});

describe('isSubCent', () => {
  it('flags qty × rate that is a fraction of a cent', () => {
    expect(isSubCent(3, 12.5)).toBe(true); // 3 × 0.125 = 0.375
    expect(isSubCent(2, 12.5)).toBe(false); // 0.25
    expect(isSubCent(1.5, 1001)).toBe(true); // 15.015
    expect(isSubCent(3, 33.33)).toBe(true); // 3 × 0.3333 = 0.9999, i.e. 99.99 cents
    expect(isSubCent(0.1, 300)).toBe(false); // float noise must not trip it
  });
});
