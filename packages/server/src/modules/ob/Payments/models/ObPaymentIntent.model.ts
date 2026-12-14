import { BaseModel } from '@/models/Model';

export type PaymentIntentStatus =
  | 'created'
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'expired'
  | 'canceled'
  | 'refunding'
  | 'refunded';

/** Evenbooks M7a: one online checkout attempt for an invoice. Never hard-deleted. */
export class ObPaymentIntent extends BaseModel {
  id!: number;
  publicRef!: string;
  invoiceId!: number;
  customerId!: number;
  linkId?: number | null;
  provider!: string;
  providerRef?: string | null;
  method?: string | null;
  amount!: number | string;
  currencyCode!: string;
  status!: PaymentIntentStatus;
  receivedAmount?: number | string | null;
  appliedAmount?: number | string | null;
  feeAmount?: number | string | null;
  /** M7d: money returned at the provider so far. */
  refundedAmount?: number | string | null;
  /** M7d: see `FeeStatus`. */
  feeStatus?: string | null;
  providerRefundId?: string | null;
  refundRequestedAt?: Date | string | null;
  refundedAt?: Date | string | null;
  paymentReceivedId?: number | null;
  needsReview!: boolean | number;
  reviewReason?: string | null;
  reviewNote?: string | null;
  reviewedBy?: number | null;
  reviewedAt?: Date | string | null;
  payerName?: string | null;
  payerEmail?: string | null;
  clientIp?: string | null;
  expiresAt?: Date | string | null;
  completedAt?: Date | string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;

  static get tableName() {
    return 'ob_payment_intents';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
