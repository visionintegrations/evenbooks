import type { TrackingCategory } from '@bigcapital/sdk-ts';

/** Modules a tracking category can apply to, as the server's OpenAPI schema defines them. */
export type TrackingCategoryModule = TrackingCategory['modules'][number];

export const TrackingCategoryModules = {
  SaleInvoices: 'sale_invoices',
  SaleEstimates: 'sale_estimates',
  SaleReceipts: 'sale_receipts',
  CreditNotes: 'credit_notes',
  ManualJournals: 'manual_journals',
  Bills: 'bills',
  VendorCredits: 'vendor_credits',
  Expenses: 'expenses',
} as const satisfies Record<string, TrackingCategoryModule>;

// The Record type makes this fail to compile when the server adds a module without a label here.
export const TRACKING_CATEGORY_MODULE_LABELS: Record<
  TrackingCategoryModule,
  string
> = {
  [TrackingCategoryModules.SaleInvoices]:
    'tracking_categories.module.sale_invoices',
  [TrackingCategoryModules.SaleEstimates]:
    'tracking_categories.module.sale_estimates',
  [TrackingCategoryModules.SaleReceipts]:
    'tracking_categories.module.sale_receipts',
  [TrackingCategoryModules.CreditNotes]:
    'tracking_categories.module.credit_notes',
  [TrackingCategoryModules.ManualJournals]:
    'tracking_categories.module.manual_journals',
  [TrackingCategoryModules.Bills]: 'tracking_categories.module.bills',
  [TrackingCategoryModules.VendorCredits]:
    'tracking_categories.module.vendor_credits',
  [TrackingCategoryModules.Expenses]: 'tracking_categories.module.expenses',
};

export const TRACKING_CATEGORY_MODULES = Object.keys(
  TRACKING_CATEGORY_MODULE_LABELS,
) as TrackingCategoryModule[];
