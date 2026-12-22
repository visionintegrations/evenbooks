import { describe, expect, it } from 'vitest';
import { BUILTIN_TERMS, defaultTermFor, dueDateForTerm, type PaymentTerm } from './terms';

const dom = (dayOfMonth: number, within = 0): PaymentTerm => ({
  id: 'x',
  name: 'x',
  type: 'day_of_month',
  dueDays: null,
  dayOfMonth,
  dueNextMonthWithinDays: within,
  active: true,
  isDefault: false,
});

describe('payment terms → due date (mirrors the engine rule)', () => {
  it('adds the term days', () => {
    expect(BUILTIN_TERMS.map((t) => dueDateForTerm('2026-12-12', t))).toEqual([
      '2026-12-12',
      '2026-12-27',
      '2027-01-11',
      '2027-02-10',
    ]);
  });

  it('day of month: this month, next month when past it or within N days, clamped to month length', () => {
    expect(dueDateForTerm('2026-12-05', dom(15))).toBe('2026-12-15');
    expect(dueDateForTerm('2026-12-20', dom(15))).toBe('2027-01-15');
    expect(dueDateForTerm('2026-12-10', dom(15, 7))).toBe('2027-01-15');
    expect(dueDateForTerm('2027-02-03', dom(31))).toBe('2027-02-28');
    expect(dueDateForTerm('2028-02-03', dom(31))).toBe('2028-02-29');
  });

  it('no term means due on the invoice date', () => {
    expect(dueDateForTerm('2026-12-12', undefined)).toBe('2026-12-12');
  });

  it('picks customer terms, then the company default, then Net 30', () => {
    const terms = BUILTIN_TERMS.map((t) => ({ ...t, isDefault: t.id === 'net_15' }));
    expect(defaultTermFor(terms, 'net_60')?.id).toBe('net_60');
    expect(defaultTermFor(terms, null)?.id).toBe('net_15');
    expect(defaultTermFor(BUILTIN_TERMS)?.id).toBe('net_30');
  });

  it('falls back to the Net 30 in the engine list when neither customer nor company set a term', () => {
    const engine = BUILTIN_TERMS.map((t, i) => ({ ...t, id: String(i + 1), builtin: undefined }));
    expect(defaultTermFor(engine, null)?.name).toBe('Net 30');
    expect(defaultTermFor(engine, '4')?.name).toBe('Net 60');
    expect(
      defaultTermFor(
        engine.filter((t) => t.name !== 'Net 30'),
        null,
      ),
    ).toBeUndefined();
  });
});
