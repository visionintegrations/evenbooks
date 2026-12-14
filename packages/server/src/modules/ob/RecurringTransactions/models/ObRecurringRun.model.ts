import { BaseModel } from '@/models/Model';
import type { RecurringTxnType } from '../RecurringTransactions.types';

/** Evenbooks B4: one transaction generated from a template (unique per occurrence key). */
export class ObRecurringRun extends BaseModel {
  templateId!: number;
  occurrenceKey!: string;
  occurrenceDate?: string | Date | null;
  kind!: 'scheduled' | 'manual';
  txnType!: RecurringTxnType;
  txnId!: number;
  createdAt!: Date;

  static get tableName() {
    return 'ob_recurring_runs';
  }
}
