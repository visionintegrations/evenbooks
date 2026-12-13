import { Model } from 'objection';
import { BaseModel } from '@/models/Model';
import { ObEstimateInvoiceLine } from './ObEstimateInvoiceLine.model';

/** Evenbooks B2: an invoice created from an estimate (full conversion or progress invoice). */
export class ObEstimateInvoice extends BaseModel {
  estimateId!: number;
  invoiceId!: number;
  kind!: 'full' | 'progress';
  percentage?: number | null;
  lines?: ObEstimateInvoiceLine[];

  static get tableName() {
    return 'ob_estimate_invoices';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }

  static get relationMappings() {
    return {
      lines: {
        relation: Model.HasManyRelation,
        modelClass: ObEstimateInvoiceLine,
        join: {
          from: 'ob_estimate_invoices.id',
          to: 'ob_estimate_invoice_lines.estimateInvoiceId',
        },
      },
    };
  }
}
