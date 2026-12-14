import { describe, expect, it } from 'vitest';
import { tieOutDrillDown } from './drillDown';

const base = { fromDate: null, toDate: '2025-12-31', basis: 'accrual' as const };

describe('tieOutDrillDown', () => {
  it('links P&L lines to the Profit and Loss report for the same dates and basis', () => {
    expect(
      tieOutDrillDown(
        { ...base, report: 'profit-loss', fromDate: '2026-01-01', toDate: '2026-03-31', basis: 'cash' },
        { accountId: 5, contactId: null },
      ),
    ).toBe('/reports/profit-and-loss?from=2026-01-01&to=2026-03-31&basis=cash');
  });

  it('links TB and BS lines with an account to the chart of accounts', () => {
    expect(tieOutDrillDown({ ...base, report: 'trial-balance' }, { accountId: 5, contactId: null })).toBe(
      '/chart-of-accounts',
    );
    expect(tieOutDrillDown({ ...base, report: 'balance-sheet' }, { accountId: 5, contactId: null })).toBe(
      '/chart-of-accounts',
    );
    expect(
      tieOutDrillDown({ ...base, report: 'balance-sheet' }, { accountId: null, contactId: null }),
    ).toBeNull();
  });

  it('links A/R lines to the customer and has no A/P target yet', () => {
    expect(tieOutDrillDown({ ...base, report: 'ar-aging' }, { accountId: null, contactId: 42 })).toBe(
      '/customers/42',
    );
    expect(tieOutDrillDown({ ...base, report: 'ar-aging' }, { accountId: null, contactId: null })).toBeNull();
    expect(tieOutDrillDown({ ...base, report: 'ap-aging' }, { accountId: null, contactId: 42 })).toBeNull();
  });
});
