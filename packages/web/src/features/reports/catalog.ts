/**
 * Every report the Reports centre lists. Keys are the engine's saved-report types
 * (`packages/server/src/modules/ob/Reports/savedReports.utils.ts` REPORT_TYPES); names use the long QuickBooks
 * Online wording so a switching user finds the report they know.
 */

export const REPORT_CATEGORIES = [
  'Business overview',
  'Who owes you',
  'Sales and customers',
  'What you owe',
  'Expenses and vendors',
  'Sales tax',
  'For my accountant',
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

/** Customise options a report supports (the Customize panel shows only these). */
export type ReportOption =
  | 'period'
  | 'asOf'
  | 'basis'
  | 'rows'
  | 'class'
  | 'location'
  | 'customer'
  | 'vendor';

export interface ReportDef {
  key: string;
  name: string;
  category: ReportCategory;
  /** Other names a user may search for. */
  aliases?: string[];
  options: ReportOption[];
  /** False: listed as "Not available yet". */
  available: boolean;
  /** False: cannot be saved as a custom report (not an engine saved-report type). Default true. */
  saveable?: boolean;
}

const PNL: ReportOption[] = ['period', 'basis', 'rows', 'class', 'location'];
const BS: ReportOption[] = ['period', 'basis', 'rows', 'class', 'location'];
const LEDGER: ReportOption[] = ['period', 'basis', 'class', 'location'];
const AGING_AR: ReportOption[] = ['asOf', 'customer', 'class', 'location'];
const AGING_AP: ReportOption[] = ['asOf', 'vendor', 'class', 'location'];

export const REPORTS: ReportDef[] = [
  // Business overview
  {
    key: 'profit-and-loss',
    name: 'Profit and Loss',
    category: 'Business overview',
    aliases: ['income statement', 'p&l', 'pnl'],
    options: PNL,
    available: true,
  },
  {
    key: 'profit-and-loss-comparison',
    name: 'Profit and Loss Comparison',
    category: 'Business overview',
    aliases: ['previous year'],
    options: PNL,
    available: true,
  },
  {
    key: 'profit-and-loss-by-month',
    name: 'Profit and Loss by Month',
    category: 'Business overview',
    aliases: ['monthly'],
    options: PNL,
    available: true,
  },
  {
    key: 'quarterly-profit-and-loss',
    name: 'Quarterly Profit and Loss Summary',
    category: 'Business overview',
    aliases: ['quarter'],
    options: PNL,
    available: true,
  },
  {
    key: 'profit-and-loss-percent-of-income',
    name: 'Profit and Loss as % of total income',
    category: 'Business overview',
    aliases: ['percent', 'percentage'],
    options: PNL,
    available: true,
  },
  {
    key: 'profit-and-loss-by-class',
    name: 'Profit and Loss by Class',
    category: 'Business overview',
    aliases: ['class', 'department'],
    options: ['period', 'basis'],
    available: true,
  },
  {
    key: 'profit-and-loss-by-location',
    name: 'Profit and Loss by Location',
    category: 'Business overview',
    aliases: ['location', 'site'],
    options: ['period', 'basis'],
    available: true,
  },
  {
    key: 'profit-and-loss-by-customer',
    name: 'Profit and Loss by Customer',
    category: 'Business overview',
    aliases: ['job', 'project'],
    options: LEDGER,
    available: true,
  },
  {
    key: 'profit-and-loss-detail',
    name: 'Profit and Loss Detail',
    category: 'Business overview',
    options: LEDGER,
    available: true,
  },
  {
    key: 'balance-sheet',
    name: 'Balance Sheet',
    category: 'Business overview',
    aliases: ['statement of financial position'],
    options: BS,
    available: true,
  },
  {
    key: 'balance-sheet-comparison',
    name: 'Balance Sheet Comparison',
    category: 'Business overview',
    options: BS,
    available: true,
  },
  {
    key: 'balance-sheet-detail',
    name: 'Balance Sheet Detail',
    category: 'Business overview',
    options: LEDGER,
    available: true,
  },
  {
    key: 'statement-of-cash-flows',
    name: 'Statement of Cash Flows',
    category: 'Business overview',
    aliases: ['cash flow'],
    options: ['period', 'rows'],
    available: true,
  },

  // Who owes you
  {
    key: 'ar-aging-summary',
    name: 'Accounts receivable aging summary',
    category: 'Who owes you',
    aliases: ['a/r aging', 'ar aging', 'receivables'],
    options: AGING_AR,
    available: true,
  },
  {
    key: 'ar-aging-detail',
    name: 'Accounts receivable aging detail',
    category: 'Who owes you',
    aliases: ['a/r aging detail'],
    options: AGING_AR,
    available: true,
  },
  {
    key: 'collections',
    name: 'Collections Report',
    category: 'Who owes you',
    aliases: ['overdue'],
    options: AGING_AR,
    available: true,
  },
  {
    key: 'customer-balance-summary',
    name: 'Customer Balance Summary',
    category: 'Who owes you',
    options: ['asOf', 'customer'],
    available: true,
  },
  {
    key: 'customer-balance-detail',
    name: 'Customer Balance Detail',
    category: 'Who owes you',
    options: AGING_AR,
    available: true,
  },
  {
    key: 'invoice-list',
    name: 'Invoice List',
    category: 'Who owes you',
    options: ['period', 'customer'],
    available: true,
  },
  {
    key: 'open-invoices',
    name: 'Open Invoices',
    category: 'Who owes you',
    aliases: ['unpaid invoices'],
    options: AGING_AR,
    available: true,
  },

  // Sales and customers
  {
    key: 'sales-by-customer-summary',
    name: 'Sales by Customer Summary',
    category: 'Sales and customers',
    options: LEDGER,
    available: true,
  },
  {
    key: 'sales-by-customer-detail',
    name: 'Sales by Customer Detail',
    category: 'Sales and customers',
    options: [...LEDGER, 'customer'],
    available: true,
  },
  {
    key: 'income-by-customer-summary',
    name: 'Income by Customer Summary',
    category: 'Sales and customers',
    options: LEDGER,
    available: true,
  },
  {
    key: 'sales-by-product-summary',
    name: 'Sales by Product/Service Summary',
    category: 'Sales and customers',
    aliases: ['items', 'sales by item'],
    options: ['period'],
    available: true,
  },
  {
    key: 'transaction-list-by-customer',
    name: 'Transaction List by Customer',
    category: 'Sales and customers',
    options: [...LEDGER, 'customer'],
    available: true,
  },
  {
    key: 'inventory-valuation-summary',
    name: 'Inventory Valuation Summary',
    category: 'Sales and customers',
    aliases: ['stock'],
    options: ['asOf'],
    available: true,
  },
  {
    key: 'inventory-valuation-detail',
    name: 'Inventory Valuation Detail',
    category: 'Sales and customers',
    options: ['period'],
    available: true,
  },

  // What you owe
  {
    key: 'ap-aging-summary',
    name: 'Accounts payable aging summary',
    category: 'What you owe',
    aliases: ['a/p aging', 'ap aging', 'payables'],
    options: AGING_AP,
    available: true,
  },
  {
    key: 'ap-aging-detail',
    name: 'Accounts payable aging detail',
    category: 'What you owe',
    aliases: ['a/p aging detail'],
    options: AGING_AP,
    available: true,
  },
  {
    key: 'bill-payment-list',
    name: 'Bill Payment List',
    category: 'What you owe',
    options: ['period', 'vendor'],
    available: true,
  },
  {
    key: 'unpaid-bills',
    name: 'Unpaid Bills',
    category: 'What you owe',
    aliases: ['open bills'],
    options: AGING_AP,
    available: true,
  },
  {
    key: 'vendor-balance-summary',
    name: 'Vendor Balance Summary',
    category: 'What you owe',
    options: ['asOf', 'vendor'],
    available: true,
  },
  {
    key: 'vendor-balance-detail',
    name: 'Vendor Balance Detail',
    category: 'What you owe',
    options: AGING_AP,
    available: true,
  },

  // Expenses and vendors
  {
    key: 'expenses-by-vendor-summary',
    name: 'Expenses by Vendor Summary',
    category: 'Expenses and vendors',
    options: LEDGER,
    available: true,
  },
  {
    key: 'purchases-by-product-detail',
    name: 'Purchases by Product/Service Detail',
    category: 'Expenses and vendors',
    aliases: ['purchases by item'],
    options: ['period'],
    available: true,
  },
  {
    key: 'transaction-list-by-vendor',
    name: 'Transaction List by Vendor',
    category: 'Expenses and vendors',
    options: [...LEDGER, 'vendor'],
    available: true,
  },

  // For my accountant
  {
    key: 'account-list',
    name: 'Account List',
    category: 'For my accountant',
    aliases: ['chart of accounts'],
    options: [],
    available: true,
  },
  {
    key: 'general-ledger',
    name: 'General Ledger',
    category: 'For my accountant',
    aliases: ['gl'],
    options: ['period', 'basis', 'class', 'location'],
    available: true,
  },
  {
    key: 'journal',
    name: 'Journal',
    category: 'For my accountant',
    aliases: ['journal entries'],
    options: ['period'],
    available: true,
  },
  {
    key: 'trial-balance',
    name: 'Trial Balance',
    category: 'For my accountant',
    aliases: ['tb'],
    options: BS,
    available: true,
  },
  {
    key: 'transaction-detail-by-account',
    name: 'Transaction Detail by Account',
    category: 'For my accountant',
    options: LEDGER,
    available: true,
  },
  {
    key: 'transaction-list-by-date',
    name: 'Transaction List by Date',
    category: 'For my accountant',
    options: LEDGER,
    available: true,
  },

  // Listed so users see they are coming (QBO has them; Evenbooks does not yet).
  { key: 'audit-log', name: 'Audit Log', category: 'For my accountant', options: [], available: false },
  {
    key: 'reconciliation-reports',
    name: 'Reconciliation Reports',
    category: 'For my accountant',
    options: [],
    available: false,
  },
  {
    key: 'vendor-1099',
    name: '1099 Transaction Detail Report',
    category: 'Expenses and vendors',
    options: [],
    available: false,
  },
  {
    key: 'estimates-by-customer',
    name: 'Estimates by Customer',
    category: 'Sales and customers',
    options: [],
    available: false,
  },
  {
    key: 'open-purchase-orders',
    name: 'Open Purchase Order List',
    category: 'Expenses and vendors',
    options: [],
    available: false,
  },
];

export const DEFAULT_FAVOURITES = ['balance-sheet', 'profit-and-loss', 'ar-aging-summary'];

// Sales tax (C2 module; the viewer shows a notice when the server does not have it yet).
REPORTS.push({
  key: 'sales-tax-liability',
  name: 'Sales Tax Liability Report',
  category: 'Sales tax',
  aliases: ['sales tax', 'tax owed', 'agency'],
  options: ['period', 'basis'],
  available: true,
  saveable: false,
});

const BY_KEY = new Map(REPORTS.map((r) => [r.key, r]));

export function reportDef(key: string): ReportDef | undefined {
  return BY_KEY.get(key);
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9%&/]+/g, ' ')
    .trim();

/** Reports whose name or alias contains every word of the query (case and punctuation ignored). */
export function searchReports(query: string, reports: ReportDef[] = REPORTS): ReportDef[] {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return reports;
  return reports.filter((r) => {
    const hay = norm([r.name, ...(r.aliases ?? [])].join(' '));
    return words.every((w) => hay.includes(w));
  });
}

/** Reports grouped by category, in centre order (empty categories dropped). */
export function byCategory(reports: ReportDef[]): { category: ReportCategory; reports: ReportDef[] }[] {
  return REPORT_CATEGORIES.map((category) => ({
    category,
    reports: reports.filter((r) => r.category === category),
  })).filter((g) => g.reports.length > 0);
}
