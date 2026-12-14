import { BaseModel } from '@/models/Model';

export type PaymentRefundStatus =
  | 'requested'
  | 'pending'
  | 'succeeded'
  | 'failed';
export type PaymentRefundKind = 'void' | 'document' | 'none';

/**
 * Evenbooks M7d: one refund of an online payment, requested in Evenbooks (`source = 'app'`) or
 * reported by the provider (`source = 'provider'`). `kind` says what it did to the books once
 * confirmed; a `document` refund owns GL rows with `reference_type = 'ObPaymentRefund'`.
 * Never hard-deleted.
 */
export class ObPaymentRefund extends BaseModel {
  id!: number;
  intentId!: number;
  paymentReceivedId?: number | null;
  provider!: string;
  attemptId?: string | null;
  providerRefundId?: string | null;
  amount!: number | string;
  creditPart!: number | string;
  appliedPart!: number | string;
  currencyCode!: string;
  status!: PaymentRefundStatus;
  kind?: PaymentRefundKind | null;
  depositAccountId?: number | null;
  receivableAccountId?: number | null;
  refundDate?: Date | string | null;
  reason?: string | null;
  reviewReason?: string | null;
  source!: 'app' | 'provider';
  requestedBy?: number | null;
  completedAt?: Date | string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;

  static get tableName() {
    return 'ob_payment_refunds';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
