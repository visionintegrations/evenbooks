import { Model } from 'objection';
import { BaseModel } from '@/models/Model';
import { ObPurchaseOrderLine } from './ObPurchaseOrderLine.model';

/** Evenbooks M7-3c: a purchase order to a vendor. It posts nothing. */
export class ObPurchaseOrder extends BaseModel {
  id!: number;
  poNumber!: string;
  vendorId!: number;
  poDate!: Date | string;
  shipToCustomerId?: number | null;
  shippingAddress?: string | null;
  shipVia?: string | null;
  vendorMessage?: string | null;
  memo?: string | null;
  currencyCode!: string;
  exchangeRate!: number;
  total!: number;
  status!: 'open' | 'closed';
  closedManuallyAt?: Date | string | null;
  userId?: number | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  lines?: ObPurchaseOrderLine[];

  static get tableName() {
    return 'ob_purchase_orders';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }

  static get relationMappings() {
    return {
      lines: {
        relation: Model.HasManyRelation,
        modelClass: ObPurchaseOrderLine,
        join: {
          from: 'ob_purchase_orders.id',
          to: 'ob_purchase_order_lines.purchaseOrderId',
        },
      },
    };
  }
}
