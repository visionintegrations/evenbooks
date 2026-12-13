import { BaseModel } from '@/models/Model';

/** Evenbooks B2: the amount of one estimate line billed on one invoice line (keyed by entry index). */
export class ObEstimateInvoiceLine extends BaseModel {
  estimateInvoiceId!: number;
  estimateId!: number;
  invoiceId!: number;
  estimateEntryIndex!: number;
  invoiceEntryIndex!: number;
  amount!: number;

  static get tableName() {
    return 'ob_estimate_invoice_lines';
  }
}
