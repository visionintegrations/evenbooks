import { BaseModel } from '@/models/Model';
import type { BillApprovalStatus } from '../BillApprovals.rules';

/** Evenbooks M7.4b: one bill approval event. Append-only; the latest row per bill is current. */
export class ObBillApproval extends BaseModel {
  id!: number;
  billId!: number;
  status!: BillApprovalStatus;
  vendorId?: number | null;
  amount!: number | string;
  currencyCode?: string | null;
  baseAmount!: number | string;
  requestedBy?: number | null;
  requestedAt?: Date | string | null;
  decidedBy?: number | null;
  decidedAt?: Date | string | null;
  note?: string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;

  static get tableName() {
    return 'ob_bill_approvals';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
