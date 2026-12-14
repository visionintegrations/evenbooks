import { BaseModel } from '@/models/Model';
import type {
  Frequency,
  RecurringTxnType,
  ScheduleType,
  TemplateStatus,
} from '../RecurringTransactions.types';

/** Evenbooks B4: a recurring transaction template (any type). */
export class ObRecurringTemplate extends BaseModel {
  name!: string;
  txnType!: RecurringTxnType;
  scheduleType!: ScheduleType;
  frequency?: Frequency | null;
  repeatInterval?: number | null;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  maxOccurrences?: number | null;
  daysInAdvance!: number;
  remindDaysBefore!: number;
  status!: TemplateStatus;
  nextDate?: string | Date | null;
  triggerDate?: string | Date | null;
  previousDate?: string | Date | null;
  occurrencesCount!: number;
  failureCount!: number;
  lastError?: string | null;
  contactId?: number | null;
  amount!: number | string;
  /** The type's create DTO, JSON. */
  payload!: string;
  createdBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_recurring_templates';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
