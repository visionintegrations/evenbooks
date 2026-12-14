import { Model } from 'objection';
import { BaseModel } from '@/models/Model';
import { ObCreditCardCreditLine } from './ObCreditCardCreditLine.model';

/** Evenbooks M8 P2: a credit card credit (a refund onto a credit card) with category lines. */
export class ObCreditCardCredit extends BaseModel {
  cardAccountId!: number;
  payeeId?: number | null;
  creditDate!: Date | string;
  referenceNo?: string | null;
  memo?: string | null;
  total!: number;
  currencyCode!: string;
  branchId?: number | null;
  userId?: number | null;
  voidedAt?: Date | string | null;
  voidedBy?: number | null;
  voidReason?: string | null;
  deletedAt?: Date | string | null;
  lines?: ObCreditCardCreditLine[];

  static get tableName() {
    return 'ob_credit_card_credits';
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

  static get relationMappings() {
    return {
      lines: {
        relation: Model.HasManyRelation,
        modelClass: ObCreditCardCreditLine,
        join: {
          from: 'ob_credit_card_credits.id',
          to: 'ob_credit_card_credit_lines.creditId',
        },
      },
    };
  }
}
