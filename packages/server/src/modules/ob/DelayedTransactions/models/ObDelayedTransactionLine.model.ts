import { BaseModel } from '@/models/Model';

/** Evenbooks B3: a line of a delayed charge or credit (amounts stored positive). */
export class ObDelayedTransactionLine extends BaseModel {
  delayedTransactionId!: number;
  index!: number;
  itemId?: number | null;
  description?: string | null;
  quantity!: number;
  rate!: number;
  amount!: number;

  static get tableName() {
    return 'ob_delayed_transaction_lines';
  }
}
