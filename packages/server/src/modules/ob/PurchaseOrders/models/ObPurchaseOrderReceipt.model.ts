import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3c: one bill or expense line that received (part of) a purchase order line. */
export class ObPurchaseOrderReceipt extends BaseModel {
  id!: number;
  purchaseOrderId!: number;
  purchaseOrderLineId!: number;
  documentType!: 'bill' | 'expense';
  documentId!: number;
  documentLineIndex!: number;
  /** The bill entry or expense category id the receipt sits on (null on older rows). */
  documentEntryId?: number | null;
  documentItemId?: number | null;
  documentAccountId?: number | null;
  quantity!: number;
  amount!: number;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_purchase_order_receipts';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
