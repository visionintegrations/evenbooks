import { BaseModel } from '@/models/Model';
import type { AllocationType } from '../CustomerDeposits.utils';

/** Evenbooks B1: an application of a customer deposit to an invoice, or a refund of it. */
export class ObCustomerDepositAllocation extends BaseModel {
  depositId!: number;
  type!: AllocationType;
  invoiceId?: number | null;
  accountId?: number | null;
  date!: Date | string;
  amount!: number;
  referenceNo?: string | null;
  memo?: string | null;
  userId?: number | null;
  voidedAt?: Date | string | null;
  voidedBy?: number | null;
  voidReason?: string | null;

  static get tableName() {
    return 'ob_customer_deposit_allocations';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }

  static get virtualAttributes() {
    return ['status'];
  }

  get status() {
    return this.voidedAt ? 'voided' : 'posted';
  }
}
