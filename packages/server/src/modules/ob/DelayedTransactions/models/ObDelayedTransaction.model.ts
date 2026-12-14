import { Model } from 'objection';
import { BaseModel } from '@/models/Model';
import { ObDelayedTransactionLine } from './ObDelayedTransactionLine.model';

/** Evenbooks B3: a delayed charge or delayed credit (non-posting). */
export class ObDelayedTransaction extends BaseModel {
  type!: 'charge' | 'credit';
  customerId!: number;
  transactionDate!: Date | string;
  transactionNo?: string | null;
  memo?: string | null;
  total!: number;
  currencyCode!: string;
  status!: 'open' | 'closed';
  invoiceId?: number | null;
  closedAt?: Date | string | null;
  userId?: number | null;
  updatedAt?: Date | string | null;
  lines?: ObDelayedTransactionLine[];

  static get tableName() {
    return 'ob_delayed_transactions';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }

  static get relationMappings() {
    return {
      lines: {
        relation: Model.HasManyRelation,
        modelClass: ObDelayedTransactionLine,
        join: {
          from: 'ob_delayed_transactions.id',
          to: 'ob_delayed_transaction_lines.delayedTransactionId',
        },
      },
    };
  }
}
