import { BaseModel } from '@/models/Model';
import type { SentDocType } from '../SalesMail.rules';

/** Evenbooks M8 P3: one email of a sales form or statement that the mail transport accepted. */
export class ObSentMail extends BaseModel {
  docType!: SentDocType;
  docId!: number;
  sentTo!: string;
  subject?: string | null;
  sentAt!: Date | string;
  userId?: number | null;

  static get tableName() {
    return 'ob_sent_mails';
  }
}
