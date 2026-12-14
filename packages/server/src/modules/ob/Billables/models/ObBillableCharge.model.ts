import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3b: a billable cost waiting to be invoiced (or billed on an invoice). */
export class ObBillableCharge extends BaseModel {
  id!: number;
  sourceType!: 'expense' | 'bill' | 'trip' | 'time';
  sourceId!: number;
  sourceLineIndex!: number;
  projectId?: number | null;
  customerId!: number;
  description?: string | null;
  costAmount!: number;
  currencyCode!: string;
  status!: 'unbilled' | 'billed';
  markupPercent?: number | null;
  markupAmount!: number;
  invoiceId?: number | null;
  invoiceLineIndex?: number | null;
  invoiceMarkupLineIndex?: number | null;
  billedAt?: Date | string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_billable_charges';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
