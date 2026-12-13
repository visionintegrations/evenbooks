import { BaseModel } from '@/models/Model';

/** Evenbooks C1: one category line of a bank-feed posting. */
export class ObBankFeedPostingLine extends BaseModel {
  postingId!: number;
  index!: number;
  accountId!: number;
  amount!: number;
  description?: string | null;
  classId?: number | null;
  locationId?: number | null;

  static get tableName() {
    return 'ob_bank_feed_posting_lines';
  }

  get timestamps() {
    return [];
  }
}
