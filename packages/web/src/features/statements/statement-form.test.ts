import { describe, expect, it } from 'vitest';
import {
  defaultSelection,
  defaultStatementForm,
  PDF_CAP,
  printError,
  statementFormError,
  toStatementParams,
  usesDateRange,
} from './statement-form';

describe('statement form', () => {
  it('defaults to balance forward over the last 30 days', () => {
    expect(defaultStatementForm('2026-12-13')).toEqual({
      statementType: 'balance_forward',
      statementDate: '2026-12-13',
      startDate: '2026-11-13',
      endDate: '2026-12-13',
    });
  });

  it('sends start/end only for range statements', () => {
    const v = defaultStatementForm('2026-12-13');
    expect(usesDateRange('open_item')).toBe(false);
    expect(toStatementParams({ ...v, statementType: 'open_item' })).toEqual({
      statementType: 'open_item',
      statementDate: '2026-12-13',
    });
    expect(toStatementParams({ ...v, statementType: 'transaction' }).startDate).toBe('2026-11-13');
  });

  it('validates dates', () => {
    const v = defaultStatementForm('2026-12-13');
    expect(statementFormError(v)).toBeNull();
    expect(statementFormError({ ...v, startDate: '2026-12-20' })).toMatch(/after/);
    expect(statementFormError({ ...v, statementType: 'open_item', startDate: '' })).toBeNull();
    expect(statementFormError({ ...v, statementDate: '' })).toMatch(/statement date/);
  });

  it('ticks customers with a balance and caps printing', () => {
    const rows = [
      { customerId: '1', name: 'A', email: '', balance: 100, overdue: false },
      { customerId: '2', name: 'B', email: '', balance: 0, overdue: false },
    ];
    expect([...defaultSelection(rows)]).toEqual(['1']);
    expect(printError(0)).toMatch(/at least one/);
    expect(printError(PDF_CAP)).toBeNull();
    expect(printError(PDF_CAP + 1)).toMatch(/at most/);
  });
});
