import { BaseModel } from '@/models/Model';

export type DepositLineType =
  | 'payment_received'
  | 'sale_receipt'
  | 'customer_deposit'
  | 'other';

/** Evenbooks A5: one line of a bank deposit (an undeposited payment/receipt, or an extra line). */
export class ObBankDepositLine extends BaseModel {
  depositId!: number;
  index!: number;
  type!: DepositLineType;
  sourceId?: number | null;
  activeSourceKey?: string | null;
  accountId!: number;
  receivedFromId?: number | null;
  description?: string | null;
  paymentMethod?: string | null;
  referenceNo?: string | null;
  amount!: number;

  static get tableName() {
    return 'ob_bank_deposit_lines';
  }

  get timestamps() {
    return [];
  }
}
