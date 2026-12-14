import { BaseModel } from '@/models/Model';

/** Evenbooks C1: de-dup key of an imported engine uncategorized bank line. */
export class ObBankFeedLine extends BaseModel {
  uncategorizedTransactionId!: number;
  accountId!: number;
  importId?: number | null;
  dedupeKey!: string;
  fitid?: string | null;
  checkNumber?: string | null;

  static get tableName() {
    return 'ob_bank_feed_lines';
  }

  get timestamps() {
    return [];
  }
}
