import { Model } from 'objection';
import { BaseModel } from '@/models/Model';
import type { PostingKind } from '../posting.utils';
import { ObBankFeedPostingLine } from './ObBankFeedPostingLine.model';

/** Evenbooks C1: the document behind an accepted bank line (add / split / transfer) or a reconcile adjustment. */
export class ObBankFeedPosting extends BaseModel {
  kind!: PostingKind;
  bankAccountId!: number;
  direction!: 'in' | 'out';
  date!: string | Date;
  amount!: number;
  payeeId?: number | null;
  memo?: string | null;
  referenceNo?: string | null;
  uncategorizedTransactionId?: number | null;
  ruleId?: number | null;
  reconciliationId?: number | null;
  currencyCode!: string;
  userId?: number | null;
  voidedAt?: string | Date | null;
  voidedBy?: number | null;
  voidReason?: string | null;
  lines?: ObBankFeedPostingLine[];

  static get tableName() {
    return 'ob_bank_feed_postings';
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
        modelClass: ObBankFeedPostingLine,
        join: {
          from: 'ob_bank_feed_postings.id',
          to: 'ob_bank_feed_posting_lines.postingId',
        },
      },
    };
  }
}
