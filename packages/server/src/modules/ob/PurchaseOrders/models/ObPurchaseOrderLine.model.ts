import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3c: a category or item line of a purchase order. */
export class ObPurchaseOrderLine extends BaseModel {
  id!: number;
  purchaseOrderId!: number;
  index!: number;
  lineType!: 'category' | 'item';
  accountId?: number | null;
  itemId?: number | null;
  description?: string | null;
  quantity!: number;
  rate!: number;
  amount!: number;
  billable!: boolean;
  billableCustomerId?: number | null;
  /** JSON text: [{categoryId, optionId}] (A2). */
  trackingCategories?: string | null;
  receivedQuantity!: number;
  receivedAmount!: number;
  closed!: boolean;

  static get tableName() {
    return 'ob_purchase_order_lines';
  }
}
