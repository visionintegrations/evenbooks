import { BaseModel } from '@/models/Model';
import type {
  EndType,
  Repeat,
  RunStatus,
  ScheduleStatus,
} from '../ReportSchedules.types';

/** Evenbooks M7.4e: an email schedule for a saved report. */
export class ObReportSchedule extends BaseModel {
  savedReportId!: number;
  repeatType!: Repeat;
  everyN!: number;
  weekday?: number | null;
  dayOfMonth?: number | null;
  secondDay?: number | null;
  startDate!: string | Date;
  nextRunDate?: string | Date | null;
  endType!: EndType;
  endDate?: string | Date | null;
  endAfter?: number | null;
  remainingRuns?: number | null;
  toRecipients!: string[];
  ccRecipients?: string[] | null;
  subject!: string;
  note?: string | null;
  attachPdf!: boolean | number;
  attachXlsx!: boolean | number;
  bodyTable!: boolean | number;
  /** System user id of the owner; the report runs with this user's permissions. */
  runAsUserId!: number;
  status!: ScheduleStatus;
  lastRunAt?: Date | string | null;
  lastStatus?: RunStatus | null;
  lastError?: string | null;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_report_schedules';
  }

  static get jsonAttributes() {
    return ['toRecipients', 'ccRecipients'];
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
