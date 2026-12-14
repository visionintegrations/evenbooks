import { describe, expect, it } from 'vitest';
import { byCategory, REPORT_CATEGORIES, REPORTS, reportDef, searchReports } from './catalog';

// Mirror of the engine's REPORT_TYPES (packages/server/src/modules/ob/Reports/savedReports.utils.ts).
const ENGINE_REPORT_TYPES = [
  'profit-and-loss',
  'profit-and-loss-comparison',
  'profit-and-loss-by-month',
  'quarterly-profit-and-loss',
  'profit-and-loss-percent-of-income',
  'profit-and-loss-by-class',
  'profit-and-loss-by-location',
  'profit-and-loss-by-customer',
  'profit-and-loss-detail',
  'balance-sheet',
  'balance-sheet-comparison',
  'balance-sheet-detail',
  'statement-of-cash-flows',
  'ar-aging-summary',
  'ar-aging-detail',
  'collections',
  'customer-balance-summary',
  'customer-balance-detail',
  'invoice-list',
  'open-invoices',
  'sales-by-customer-summary',
  'sales-by-customer-detail',
  'income-by-customer-summary',
  'sales-by-product-summary',
  'transaction-list-by-customer',
  'inventory-valuation-summary',
  'inventory-valuation-detail',
  'ap-aging-summary',
  'ap-aging-detail',
  'bill-payment-list',
  'unpaid-bills',
  'vendor-balance-summary',
  'vendor-balance-detail',
  'expenses-by-vendor-summary',
  'purchases-by-product-detail',
  'transaction-list-by-vendor',
  'account-list',
  'general-ledger',
  'journal',
  'trial-balance',
  'transaction-detail-by-account',
  'transaction-list-by-date',
];

describe('report catalogue', () => {
  it('available report keys are exactly the engine saved-report types', () => {
    expect(
      REPORTS.filter((r) => r.available && r.saveable !== false)
        .map((r) => r.key)
        .sort(),
    ).toEqual([...ENGINE_REPORT_TYPES].sort());
  });

  it('has unique keys and names', () => {
    expect(new Set(REPORTS.map((r) => r.key)).size).toBe(REPORTS.length);
    expect(new Set(REPORTS.map((r) => r.name)).size).toBe(REPORTS.length);
  });

  it('finds reports by name words and aliases, ignoring case and punctuation', () => {
    expect(searchReports('a/r aging').map((r) => r.key)).toEqual(['ar-aging-summary', 'ar-aging-detail']);
    expect(searchReports('income statement').map((r) => r.key)).toEqual(['profit-and-loss']);
    expect(searchReports('LOSS customer').map((r) => r.key)).toEqual(['profit-and-loss-by-customer']);
    expect(searchReports('  ')).toHaveLength(REPORTS.length);
    expect(searchReports('zzz')).toEqual([]);
  });

  it('groups by category in centre order', () => {
    const groups = byCategory(REPORTS);
    expect(groups.map((g) => g.category)).toEqual([...REPORT_CATEGORIES]);
    expect(byCategory(searchReports('vendor')).map((g) => g.category)).toEqual([
      'Payables',
      'Expenses and purchases',
    ]);
    expect(reportDef('trial-balance')?.category).toBe('Ledgers and accountant tools');
  });
});
