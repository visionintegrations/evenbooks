/**
 * Evenbooks C3: report types a saved (custom) report can be based on. The web
 * catalogue (`packages/web/src/features/reports/catalog.ts`) uses the same keys.
 */
export const REPORT_TYPES = [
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
  // Evenbooks M7.2
  'project-profitability',
  'time-activities',
  'unbilled-time',
  // Evenbooks M7.4d: report builder spec (options.spec).
  'custom',
] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

export const SAVED_REPORT_ERRORS = {
  REPORT_TYPE_UNKNOWN: 'REPORT_TYPE_UNKNOWN',
  SAVED_REPORT_NAME_REQUIRED: 'SAVED_REPORT_NAME_REQUIRED',
  SAVED_REPORT_NAME_TAKEN: 'SAVED_REPORT_NAME_TAKEN',
  SAVED_REPORT_NOT_FOUND: 'SAVED_REPORT_NOT_FOUND',
  SAVED_REPORT_OPTIONS_INVALID: 'SAVED_REPORT_OPTIONS_INVALID',
  REPORT_GROUP_NOT_FOUND: 'REPORT_GROUP_NOT_FOUND',
} as const;

export const MAX_OPTIONS_BYTES = 16 * 1024;
export const MAX_NAME_LENGTH = 100;

export interface SavedReportInput {
  name?: string;
  reportType?: string;
  options?: unknown;
  groupId?: number | null;
  shared?: boolean;
}

/** Normalises and validates a saved report; returns the error type or the clean value. */
export const validateSavedReport = (
  input: SavedReportInput,
  partial = false,
):
  | { error: keyof typeof SAVED_REPORT_ERRORS }
  | {
      value: {
        name?: string;
        reportType?: ReportType;
        options?: Record<string, unknown>;
        groupId?: number | null;
        shared?: boolean;
      };
    } => {
  const value: {
    name?: string;
    reportType?: ReportType;
    options?: Record<string, unknown>;
    groupId?: number | null;
    shared?: boolean;
  } = {};

  if (!partial || input.name !== undefined) {
    const name = (input.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > MAX_NAME_LENGTH) {
      return { error: 'SAVED_REPORT_NAME_REQUIRED' };
    }
    value.name = name;
  }
  if (!partial || input.reportType !== undefined) {
    if (!REPORT_TYPES.includes(input.reportType as ReportType)) {
      return { error: 'REPORT_TYPE_UNKNOWN' };
    }
    value.reportType = input.reportType as ReportType;
  }
  if (!partial || input.options !== undefined) {
    const options = input.options ?? {};
    if (
      typeof options !== 'object' ||
      Array.isArray(options) ||
      options === null
    ) {
      return { error: 'SAVED_REPORT_OPTIONS_INVALID' };
    }
    if (
      Buffer.byteLength(JSON.stringify(options), 'utf8') > MAX_OPTIONS_BYTES
    ) {
      return { error: 'SAVED_REPORT_OPTIONS_INVALID' };
    }
    value.options = options as Record<string, unknown>;
    if (
      (value.reportType ?? input.reportType) === 'custom' &&
      (typeof (options as any).spec !== 'object' ||
        (options as any).spec === null)
    ) {
      return { error: 'SAVED_REPORT_OPTIONS_INVALID' };
    }
  }
  // Evenbooks M7.4d: group and visibility.
  if (input.groupId !== undefined) {
    if (
      input.groupId !== null &&
      (!Number.isInteger(input.groupId) || input.groupId <= 0)
    ) {
      return { error: 'REPORT_GROUP_NOT_FOUND' };
    }
    value.groupId = input.groupId;
  }
  if (input.shared !== undefined) value.shared = Boolean(input.shared);
  return { value };
};
