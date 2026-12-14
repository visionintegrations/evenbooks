import { BaseModel } from '@/models/Model';

/**
 * Evenbooks M7d: the processing fee of one online payment, posted as Dr fee account / Cr the
 * payment's deposit account (GL `reference_type = 'ObPaymentFee'`). Voided by reversing rows,
 * never deleted.
 */
export class ObPaymentFee extends BaseModel {
  id!: number;
  intentId!: number;
  paymentReceivedId?: number | null;
  feeAccountId!: number;
  depositAccountId!: number;
  amount!: number | string;
  currencyCode!: string;
  feeDate!: Date | string;
  providerFeeRef?: string | null;
  voidedAt?: Date | string | null;
  voidedBy?: number | null;
  voidReason?: string | null;
  createdAt?: Date | string;
  updatedAt?: Date | string;

  static get tableName() {
    return 'ob_payment_fees';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
