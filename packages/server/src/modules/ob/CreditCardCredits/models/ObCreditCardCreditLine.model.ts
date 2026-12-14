import { BaseModel } from '@/models/Model';

/** Evenbooks M8 P2: one category line of a credit card credit. */
export class ObCreditCardCreditLine extends BaseModel {
  creditId!: number;
  index!: number;
  accountId!: number;
  description?: string | null;
  amount!: number;

  static get tableName() {
    return 'ob_credit_card_credit_lines';
  }

  get timestamps() {
    return [];
  }
}
