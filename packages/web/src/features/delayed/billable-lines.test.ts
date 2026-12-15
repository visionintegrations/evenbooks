import { describe, expect, it } from 'vitest';
import type { BillableCharge } from '@/data/types';
import {
  chargeAmountCents,
  formatPercentMilli,
  markupCents,
  parsePercentMilli,
  pickedChargeRows,
  pickedChargesTotal,
  sourceLabel,
  toBillableChargeInputs,
} from './billable-lines';

const charge = (over: Partial<BillableCharge> = {}): BillableCharge => ({
  id: '1',
  sourceType: 'expense',
  sourceId: '10',
  sourceLineIndex: 1,
  sourceDate: '2026-12-01',
  sourceNumber: 'EXP-1',
  projectId: null,
  customerId: 'c1',
  description: 'Materials',
  cost: 20000,
  currencyCode: 'USD',
  status: 'unbilled',
  markupPercent: null,
  markupAmount: 0,
  invoiceId: null,
  ...over,
});

describe('markup percent parsing (integer thousandths, no floats)', () => {
  it('parses plain and decimal percents up to three decimals', () => {
    expect(parsePercentMilli('10')).toBe(10000);
    expect(parsePercentMilli(' 12.5 ')).toBe(12500);
    expect(parsePercentMilli('0.125')).toBe(125);
    expect(parsePercentMilli('0')).toBe(0);
    expect(parsePercentMilli('1000')).toBe(1000000);
    expect(parsePercentMilli('.5')).toBe(500);
  });

  it('rejects blanks, negatives, more than 3 decimals and anything above 1000 %', () => {
    expect(parsePercentMilli('')).toBeNull();
    expect(parsePercentMilli('-1')).toBeNull();
    expect(parsePercentMilli('1.2345')).toBeNull();
    expect(parsePercentMilli('1000.001')).toBeNull();
    expect(parsePercentMilli('abc')).toBeNull();
  });

  it('formats thousandths back to the shortest percent text', () => {
    expect(formatPercentMilli(10000)).toBe('10');
    expect(formatPercentMilli(12500)).toBe('12.5');
    expect(formatPercentMilli(125)).toBe('0.125');
  });
});

describe('markup maths', () => {
  it('markup = cost × pct / 100, rounded half-up to the cent', () => {
    expect(markupCents(20000, 10000)).toBe(2000); // 200.00 at 10 % = 20.00
    expect(markupCents(1005, 50000)).toBe(503); // 10.05 at 50 % = 5.025 → 5.03
    expect(markupCents(333, 33333)).toBe(111); // 3.33 at 33.333 % = 1.10998... → 1.11
    expect(markupCents(1, 50000)).toBe(1); // 0.005 → 0.01
    expect(markupCents(1, 49999)).toBe(0);
    expect(markupCents(20000, 0)).toBe(0);
  });

  it('is exact where floats are not (0.1 + 0.2 style inputs)', () => {
    // 1.15 × 10 % = 0.115 → 0.12 (a float would give 0.11499999...)
    expect(markupCents(115, 10000)).toBe(12);
    expect(markupCents(999999999, 100000)).toBe(999999999); // big costs stay exact (BigInt)
  });

  it('amount = cost + markup', () => {
    expect(chargeAmountCents(20000, 10000)).toBe(22000);
    expect(chargeAmountCents(1005, 50000)).toBe(1508);
  });
});

describe('picked charges', () => {
  it('labels the source', () => {
    expect(sourceLabel(charge())).toBe('Expense EXP-1');
    expect(sourceLabel(charge({ sourceType: 'bill', sourceNumber: null }))).toBe('Bill');
    expect(sourceLabel(charge({ sourceType: 'trip', sourceNumber: '7' }))).toBe('Mileage 7');
    expect(sourceLabel(charge({ sourceType: 'time', sourceNumber: null }))).toBe('Time');
  });

  it('totals cost + markup and builds read-only rows', () => {
    const picked = [
      { charge: charge(), markupMilli: 10000 },
      { charge: charge({ id: '2', cost: 1005, description: null }), markupMilli: 50000 },
    ];
    expect(pickedChargesTotal(picked)).toBe(22000 + 1508);
    expect(pickedChargeRows(picked)).toEqual([
      { id: '1', label: 'Expense EXP-1', description: 'Materials', markup: '10', amount: 22000 },
      { id: '2', label: 'Expense EXP-1', description: '', markup: '50', amount: 1508 },
    ]);
  });

  it('sends ids with the markup percent', () => {
    expect(
      toBillableChargeInputs([
        { charge: charge(), markupMilli: 10000 },
        { charge: charge({ id: '9' }), markupMilli: 12500 },
      ]),
    ).toEqual([
      { id: '1', markupPercent: 10 },
      { id: '9', markupPercent: 12.5 },
    ]);
  });
});

describe('mileage trip charges (M7-3d-c)', () => {
  it('have no markup: rows say so and the save sends 0 %', () => {
    const picked = [
      { charge: charge({ id: 't1', sourceType: 'trip', sourceNumber: null, cost: 9600 }), markupMilli: 0 },
    ];
    expect(pickedChargesTotal(picked)).toBe(9600);
    expect(pickedChargeRows(picked)[0]).toMatchObject({ label: 'Mileage', markup: null, amount: 9600 });
    expect(toBillableChargeInputs(picked)).toEqual([{ id: 't1', markupPercent: 0 }]);
  });
});
