/**
 * Every report the Reports centre lists. Keys are the engine's saved-report types
 * (`packages/server/src/modules/ob/Reports/savedReports.utils.ts` REPORT_TYPES); names use the long QuickBooks
 * Online wording so a switching user finds the report they know.
 */

export const REPORT_CATEGORIES = [
  'Financial statements',
  'Business overview',
  'Receivables',
  'Sales',
  'Payables',
  'Expenses and purchases',
  'Sales tax',
  'Ledgers and accountant tools',
] as const;

export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

/** Customise options a report supports (the Customize panel shows only these). */
export type ReportOption =
  'period' | 'asOf' | 'basis' | 'rows' | 'class' | 'location' | 'customer' | 'vendor' | 'budget';

/** "Display columns by" choices (the engine's date periods, or the by-customer / by-dimension reports). */
export const COLUMNS_BY = [
  'total',
  'months',
  'quarters',
  'years',
  'customers',
  'classes',
  'locations',
  'subdivision',
] as const;
export type ColumnsBy = (typeof COLUMNS_BY)[number];

export const COLUMNS_BY_LABELS: Record<ColumnsBy, string> = {
  total: 'Total only',
  months: 'Months',
  quarters: 'Quarters',
  years: 'Years',
  customers: 'Customers',
  classes: 'Classes',
  locations: 'Locations',
  subdivision: 'Subdivision',
};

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
  /** "Display columns by" choices the viewer offers (none: total only). */
  columnsBy?: ColumnsBy[];
}

const PNL: ReportOption[] = ['period', 'basis', 'rows', 'class', 'location'];
const BS: ReportOption[] = ['period', 'basis', 'rows', 'class', 'location'];
const LEDGER: ReportOption[] = ['period', 'basis', 'class', 'location'];
const AGING_AR: ReportOption[] = ['asOf', 'customer', 'class', 'location'];
const AGING_AP: ReportOption[] = ['asOf', 'vendor', 'class', 'location'];

export const REPORTS: ReportDef[] = [
  // Financial statements
  {
    key: 'profit-and-loss',
    name: 'Profit and Loss',
    category: 'Financial statements',
    aliases: ['income statement', 'p&l', 'pnl'],
    options: PNL,
    available: true,
    columnsBy: ['total', 'months', 'quarters', 'years', 'customers', 'classes', 'locations'],
  },
  {
    key: 'profit-and-loss-comparison',
    name: 'Profit and Loss Comparison',
    category: 'Financial statements',
    aliases: ['previous year'],
    options: PNL,
    available: true,
  },
  {
    key: 'profit-and-loss-by-month',
    name: 'Profit and Loss by Month',
    category: 'Financial statements',
    aliases: ['monthly'],
    options: PNL,
    available: true,
  },
  {
    key: 'quarterly-profit-and-loss',
    name: 'Quarterly Profit and Loss Summary',
    category: 'Financial statements',
    aliases: ['quarter'],
    options: PNL,
    available: true,
  },
  {
    key: 'profit-and-loss-percent-of-income',
    name: 'Profit and Loss as % of total income',
    category: 'Financial statements',
    aliases: ['percent', 'percentage'],
    options: PNL,
    available: true,
  },
  {
    key: 'profit-and-loss-by-class',
    name: 'Profit and Loss by Class',
    category: 'Financial statements',
    aliases: ['class', 'department'],
    options: ['period', 'basis'],
    available: true,
  },
  {
    key: 'profit-and-loss-by-location',
    name: 'Profit and Loss by Location',
    category: 'Financial statements',
    aliases: ['location', 'site'],
    options: ['period', 'basis'],
    available: true,
  },
  {
    key: 'profit-and-loss-by-customer',
    name: 'Profit and Loss by Customer',
    category: 'Financial statements',
    aliases: ['job', 'project'],
    options: LEDGER,
    available: true,
  },
  {
    key: 'profit-and-loss-detail',
    name: 'Profit and Loss Detail',
    category: 'Financial statements',
    options: LEDGER,
    available: true,
  },
  {
    key: 'balance-sheet',
    name: 'Balance Sheet',
    category: 'Financial statements',
    aliases: ['statement of financial position'],
    options: BS,
    available: true,
    columnsBy: ['total', 'months', 'quarters', 'years'],
  },
  {
    key: 'balance-sheet-comparison',
    name: 'Balance Sheet Comparison',
    category: 'Financial statements',
    options: BS,
    available: true,
  },
  {
    key: 'balance-sheet-detail',
    name: 'Balance Sheet Detail',
    category: 'Financial statements',
    options: LEDGER,
    available: true,
  },
  {
    key: 'statement-of-cash-flows',
    name: 'Statement of Cash Flows',
    category: 'Financial statements',
    aliases: ['cash flow'],
    options: ['period', 'rows'],
    available: true,
  },

  // Receivables
  {
    key: 'ar-aging-summary',
    name: 'Accounts receivable aging summary',
    category: 'Receivables',
    aliases: ['a/r aging', 'ar aging', 'receivables'],
    options: AGING_AR,
    available: true,
  },
  {
    key: 'ar-aging-detail',
    name: 'Accounts receivable aging detail',
    category: 'Receivables',
    aliases: ['a/r aging detail'],
    options: AGING_AR,
    available: true,
  },
  {
    key: 'collections',
    name: 'Collections Report',
    category: 'Receivables',
    aliases: ['overdue'],
    options: AGING_AR,
    available: true,
  },
  {
    key: 'customer-balance-summary',
    name: 'Customer Balance Summary',
    category: 'Receivables',
    options: ['asOf', 'customer'],
    available: true,
  },
  {
    key: 'customer-balance-detail',
    name: 'Customer Balance Detail',
    category: 'Receivables',
    options: ['asOf', 'customer'],
    available: true,
  },
  {
    key: 'invoice-list',
    name: 'Invoice List',
    category: 'Receivables',
    options: ['period', 'customer', 'class', 'location'],
    available: true,
  },
  {
    key: 'open-invoices',
    name: 'Open Invoices',
    category: 'Receivables',
    aliases: ['unpaid invoices'],
    options: AGING_AR,
    available: true,
  },

  // Sales
  {
    key: 'sales-by-customer-summary',
    name: 'Sales by Customer Summary',
    category: 'Sales',
    options: LEDGER,
    available: true,
  },
  {
    key: 'sales-by-customer-detail',
    name: 'Sales by Customer Detail',
    category: 'Sales',
    options: [...LEDGER, 'customer'],
    available: true,
  },
  {
    key: 'income-by-customer-summary',
    name: 'Income by Customer Summary',
    category: 'Sales',
    options: LEDGER,
    available: true,
  },
  {
    key: 'sales-by-product-summary',
    name: 'Sales by Product/Service Summary',
    category: 'Sales',
    aliases: ['items', 'sales by item'],
    options: ['period'],
    available: true,
  },
  {
    key: 'transaction-list-by-customer',
    name: 'Transaction List by Customer',
    category: 'Sales',
    options: [...LEDGER, 'customer'],
    available: true,
  },
  {
    key: 'inventory-valuation-summary',
    name: 'Inventory Valuation Summary',
    category: 'Sales',
    aliases: ['stock'],
    options: ['asOf'],
    available: true,
  },
  {
    key: 'inventory-valuation-detail',
    name: 'Inventory Valuation Detail',
    category: 'Sales',
    options: ['period'],
    available: true,
  },

  // Payables
  {
    key: 'ap-aging-summary',
    name: 'Accounts payable aging summary',
    category: 'Payables',
    aliases: ['a/p aging', 'ap aging', 'payables'],
    options: AGING_AP,
    available: true,
  },
  {
    key: 'ap-aging-detail',
    name: 'Accounts payable aging detail',
    category: 'Payables',
    aliases: ['a/p aging detail'],
    options: AGING_AP,
    available: true,
  },
  {
    key: 'bill-payment-list',
    name: 'Bill Payment List',
    category: 'Payables',
    options: ['period', 'vendor', 'class', 'location'],
    available: true,
  },
  {
    key: 'unpaid-bills',
    name: 'Unpaid Bills',
    category: 'Payables',
    aliases: ['open bills'],
    options: AGING_AP,
    available: true,
  },
  {
    key: 'vendor-balance-summary',
    name: 'Vendor Balance Summary',
    category: 'Payables',
    options: ['asOf', 'vendor'],
    available: true,
  },
  {
    key: 'vendor-balance-detail',
    name: 'Vendor Balance Detail',
    category: 'Payables',
    options: ['asOf', 'vendor'],
    available: true,
  },

  // Expenses and purchases
  {
    key: 'expenses-by-vendor-summary',
    name: 'Expenses by Vendor Summary',
    category: 'Expenses and purchases',
    options: LEDGER,
    available: true,
  },
  {
    key: 'purchases-by-product-detail',
    name: 'Purchases by Product/Service Detail',
    category: 'Expenses and purchases',
    aliases: ['purchases by item'],
    options: ['period'],
    available: true,
  },
  {
    key: 'transaction-list-by-vendor',
    name: 'Transaction List by Vendor',
    category: 'Expenses and purchases',
    options: [...LEDGER, 'vendor'],
    available: true,
  },

  // Ledgers and accountant tools
  {
    key: 'account-list',
    name: 'Account List',
    category: 'Ledgers and accountant tools',
    aliases: ['chart of accounts'],
    options: [],
    available: true,
  },
  {
    key: 'general-ledger',
    name: 'General Ledger',
    category: 'Ledgers and accountant tools',
    aliases: ['gl'],
    options: ['period', 'basis', 'class', 'location'],
    available: true,
  },
  {
    key: 'journal',
    name: 'Journal',
    category: 'Ledgers and accountant tools',
    aliases: ['journal entries'],
    options: ['period'],
    available: true,
  },
  {
    key: 'trial-balance',
    name: 'Trial Balance',
    category: 'Ledgers and accountant tools',
    aliases: ['tb'],
    options: BS,
    available: true,
  },
  {
    key: 'transaction-detail-by-account',
    name: 'Transaction Detail by Account',
    category: 'Ledgers and accountant tools',
    options: LEDGER,
    available: true,
  },
  {
    key: 'transaction-list-by-date',
    name: 'Transaction List by Date',
    category: 'Ledgers and accountant tools',
    options: LEDGER,
    available: true,
  },

  {
    key: 'open-purchase-orders',
    name: 'Open Purchase Order List',
    category: 'Expenses and purchases',
    aliases: ['purchase orders', 'po'],
    options: ['period', 'vendor'],
    available: true,
    saveable: false,
  },

  // M8 P9a (G28): its own page (features/audit-log), not the report viewer.
  {
    key: 'audit-log',
    name: 'Audit Log',
    category: 'Ledgers and accountant tools',
    aliases: ['audit trail', 'history', 'changes'],
    options: [],
    available: true,
    saveable: false,
  },

  // Listed so users see they are coming (QBO has them; Evenbooks does not yet).
  {
    key: 'reconciliation-reports',
    name: 'Reconciliation Reports',
    category: 'Ledgers and accountant tools',
    options: [],
    available: false,
  },
  {
    key: 'estimates-by-customer',
    name: 'Estimates by Customer',
    category: 'Sales',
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

// 1099 tracking (M7-3a): own screens (Vendor1099ReportPage), not engine saved-report types.
REPORTS.push(
  {
    key: 'vendor-1099-summary',
    name: '1099 Contractor Summary',
    category: 'Expenses and purchases',
    aliases: ['1099', 'contractor', 'nec', 'misc'],
    options: [],
    available: true,
    saveable: false,
  },
  {
    key: 'vendor-1099',
    name: '1099 Transaction Detail Report',
    category: 'Expenses and purchases',
    aliases: ['1099', 'contractor'],
    options: [],
    available: true,
    saveable: false,
  },
);

// M7.4c budget reports (budget picker; not engine saved-report types).
REPORTS.push(
  {
    key: 'budget-overview',
    name: 'Budget Overview',
    category: 'Business overview',
    aliases: ['budget', 'budgets', 'plan'],
    options: ['period', 'rows', 'budget'],
    available: true,
    saveable: false,
    columnsBy: ['total', 'months', 'quarters', 'subdivision'],
  },
  {
    key: 'budget-vs-actuals',
    name: 'Budget vs. Actuals',
    category: 'Business overview',
    aliases: ['budget', 'budgets', 'variance', 'over budget'],
    options: ['period', 'basis', 'rows', 'budget'],
    available: true,
    saveable: false,
    columnsBy: ['total', 'months', 'quarters', 'subdivision'],
  },
);
// Mileage (M7-3d): own screen (MileageDeductionReportPage), not an engine saved-report type.
REPORTS.push({
  key: 'mileage-deduction',
  name: 'Mileage Deduction',
  category: 'Expenses and purchases',
  aliases: ['mileage', 'miles', 'vehicle', 'trips'],
  options: [],
  available: true,
  saveable: false,
});

// M8-FX slice 4: exchange gain and loss (own screens in features/fx-revaluation, not engine saved-report types).
REPORTS.push(
  {
    key: 'realized-gain-loss',
    name: 'Realized Gain and Loss',
    category: 'Ledgers and accountant tools',
    aliases: ['exchange', 'currency', 'foreign', 'fx', 'multicurrency', 'gain', 'loss'],
    options: [],
    available: true,
    saveable: false,
  },
  {
    key: 'unrealized-gain-loss',
    name: 'Unrealized Gain and Loss',
    category: 'Ledgers and accountant tools',
    aliases: ['exchange', 'currency', 'foreign', 'fx', 'multicurrency', 'revaluation', 'revalue'],
    options: [],
    available: true,
    saveable: false,
  },
);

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
