import { BaseModel } from '@/models/Model';
import type { RunKind, RunStatus } from '../ReportSchedules.types';

/** Evenbooks M7.4e: one send of a schedule (unique per schedule and run key: the send claim). */
export class ObReportScheduleRun extends BaseModel {
  scheduleId!: number;
  runKey!: string;
  runDate!: string | Date;
  kind!: RunKind;
  status!: RunStatus;
  error?: string | null;
  recipients?: string[] | null;
  rejectedRecipients?: { email: string; reason: string }[] | null;
  periodFrom?: string | Date | null;
  periodTo?: string | Date | null;
  attachmentBytes?: number | null;
  triggeredBy?: number | null;
  sentAt?: Date | string | null;
  createdAt!: Date | string;

  static get tableName() {
    return 'ob_report_schedule_runs';
  }

  static get jsonAttributes() {
    return ['recipients', 'rejectedRecipients'];
  }
}
