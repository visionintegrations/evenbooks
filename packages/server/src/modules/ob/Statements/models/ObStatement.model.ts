import { BaseModel } from '@/models/Model';

/** Evenbooks B3: a saved (non-posting) customer statement record. */
export class ObStatement extends BaseModel {
  customerId!: number;
  statementType!: 'balance_forward' | 'open_item' | 'transaction';
  statementDate!: Date | string;
  startDate?: Date | string | null;
  endDate?: Date | string | null;
  endingBalance!: number;
  currencyCode!: string;
  userId?: number | null;
  createdAt?: Date | string;

  static get tableName() {
    return 'ob_statements';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
