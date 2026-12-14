import { BaseModel } from '@/models/Model';

/** Evenbooks M7a: which online payment options an invoice offers (defaults come from settings). */
export class ObInvoicePaymentOptions extends BaseModel {
  id!: number;
  invoiceId!: number;
  card!: boolean | number;
  bank!: boolean | number;
  allowPartial!: boolean | number;

  static get tableName() {
    return 'ob_invoice_payment_options';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
