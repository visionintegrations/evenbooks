export enum TrackingCategoryModule {
  ManualJournals = 'manual_journals',
  SaleInvoices = 'sale_invoices',
  SaleEstimates = 'sale_estimates',
  // Evenbooks A2: every document with lines.
  SaleReceipts = 'sale_receipts',
  CreditNotes = 'credit_notes',
  Bills = 'bills',
  VendorCredits = 'vendor_credits',
  Expenses = 'expenses',
}

export const TRACKING_CATEGORY_MODULES = Object.values(TrackingCategoryModule);

export interface ITrackingCategoryAssignment {
  categoryId: number;
  optionId: number;
}

export interface ITrackingCategoryEntry {
  index?: number;
  trackingCategories?: ITrackingCategoryAssignment[];
}
