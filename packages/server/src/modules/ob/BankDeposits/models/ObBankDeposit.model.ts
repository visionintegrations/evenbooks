import { Model } from 'objection';
import { BaseModel } from '@/models/Model';
import { ObBankDepositLine } from './ObBankDepositLine.model';

/** Evenbooks A5: a bank deposit grouping undeposited payments and extra lines. */
export class ObBankDeposit extends BaseModel {
  depositAccountId!: number;
  depositDate!: Date | string;
  referenceNo?: string | null;
  memo?: string | null;
  cashBackAccountId?: number | null;
  cashBackAmount!: number;
  cashBackMemo?: string | null;
  total!: number;
  currencyCode!: string;
  branchId?: number | null;
  userId?: number | null;
  voidedAt?: Date | string | null;
  voidedBy?: number | null;
  voidReason?: string | null;
  deletedAt?: Date | string | null;
  lines?: ObBankDepositLine[];

  static get tableName() {
    return 'ob_bank_deposits';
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
        modelClass: ObBankDepositLine,
        join: {
          from: 'ob_bank_deposits.id',
          to: 'ob_bank_deposit_lines.depositId',
        },
      },
    };
  }
}
