/** M7.4e report email schedules (design/m7-scheduled-reports.md). Dates are ISO `YYYY-MM-DD`. */

export type Repeat = 'daily' | 'weekly' | 'semi_monthly' | 'monthly';
export type EndType = 'none' | 'on_date' | 'after_n';
export type ScheduleStatus = 'active' | 'paused' | 'ended';
/** The list's Email column: on, paused, failed (last run failed or skipped) or ended. */
export type EmailStatus = 'on' | 'paused' | 'failed' | 'ended';
export type RunStatus = 'sending' | 'sent' | 'failed' | 'skipped';
export type AttachmentFormat = 'xlsx' | 'pdf';

export interface Recurrence {
  repeat: Repeat;
  everyN: number;
  /** Weekly: 0 = Sunday ... 6 = Saturday. */
  weekday: number | null;
  /** Monthly / twice a month: 1-31 (31 = the month's last day). */
  dayOfMonth: number | null;
  /** Twice a month: the second day, after `dayOfMonth`. */
  secondDay: number | null;
  startDate: string;
  endType: EndType;
  endDate: string | null;
  endAfter: number | null;
}

export interface ReportSchedule extends Recurrence {
  id: number;
  savedReportId: string;
  reportName: string | null;
  reportType: string | null;
  /** The saved report is private to another user: its name, subject and note are withheld. */
  reportPrivate?: boolean;
  repeatLabel: string;
  nextRunDate: string | null;
  remainingRuns: number | null;
  to: string[];
  cc: string[];
  subject: string;
  note: string | null;
  attachPdf: boolean;
  attachXlsx: boolean;
  bodyTable: boolean;
  runAsUserId: number | null;
  status: ScheduleStatus;
  emailStatus: EmailStatus;
  lastRunAt: string | null;
  lastStatus: RunStatus | null;
  lastError: string | null;
}

export interface ScheduleRun {
  id: number;
  runDate: string | null;
  kind: 'scheduled' | 'manual';
  status: RunStatus;
  error: string | null;
  recipients: string[];
  rejectedRecipients: { email: string; reason: string }[];
  periodFrom: string | null;
  periodTo: string | null;
  attachmentBytes: number | null;
  sentAt: string | null;
}

/** Create/edit body (edit sends the whole form too). */
export interface ScheduleInput extends Recurrence {
  savedReportId: string;
  to: string[];
  cc: string[];
  /** Left out on an edit of a schedule whose report is private to someone else (the stored value stays). */
  subject?: string;
  note?: string;
  attachPdf: boolean;
  attachXlsx: boolean;
  bodyTable: boolean;
}

export interface ScheduleSettings {
  /** Domains outside the company that schedules may email (exact match). */
  allowedDomains: string[];
  /** Saved report types the engine can schedule. */
  schedulableReportTypes: string[];
}

/** A company user who can receive scheduled reports. */
export interface OrgUser {
  email: string;
  name: string;
}

export interface PreviewFile {
  blob: Blob;
  filename: string;
}

export interface ReportSchedulesSource {
  list(includeEnded: boolean): Promise<ReportSchedule[]>;
  get(id: number): Promise<ReportSchedule>;
  create(input: ScheduleInput): Promise<ReportSchedule>;
  edit(id: number, input: ScheduleInput): Promise<ReportSchedule>;
  pause(id: number): Promise<ReportSchedule>;
  resume(id: number): Promise<ReportSchedule>;
  end(id: number): Promise<void>;
  sendNow(id: number, toRecipients: boolean): Promise<ScheduleRun>;
  runs(id: number): Promise<ScheduleRun[]>;
  preview(schedule: ReportSchedule, format: AttachmentFormat): Promise<PreviewFile>;
  settings(): Promise<ScheduleSettings>;
  saveAllowedDomains(domains: string[]): Promise<string[]>;
  users(): Promise<OrgUser[]>;
}
