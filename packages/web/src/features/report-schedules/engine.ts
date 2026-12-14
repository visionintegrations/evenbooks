/**
 * M7.4e report schedules against the engine (`/api/ob/report-schedules`). Bodies go out in snake_case;
 * `request()` camelises the answers.
 */
import { request, requestBlob } from '@/data/engine/http';
import type {
  AttachmentFormat,
  OrgUser,
  ReportSchedule,
  ReportSchedulesSource,
  ScheduleInput,
  ScheduleRun,
} from './types';

type RawSchedule = Omit<ReportSchedule, 'savedReportId' | 'subject'> & {
  savedReportId: number | string;
  subject: string | null;
};

interface RawRun {
  id: number;
  runDate?: string | null;
  kind?: ScheduleRun['kind'];
  status: ScheduleRun['status'];
  error?: string | null;
  recipients?: string[] | null;
  rejectedRecipients?: { email: string; reason: string }[] | null;
  periodFrom?: string | null;
  periodTo?: string | null;
  attachmentBytes?: number | null;
  sentAt?: string | null;
}

interface RawUser {
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  active?: boolean | number | null;
  inviteAcceptedAt?: string | null;
}

const day = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : null);

export const mapSchedule = (r: RawSchedule): ReportSchedule => ({
  ...r,
  id: Number(r.id),
  savedReportId: String(r.savedReportId),
  everyN: Number(r.everyN ?? 1),
  to: r.to ?? [],
  cc: r.cc ?? [],
  subject: r.subject ?? '',
  note: r.note ?? null,
  startDate: day(r.startDate) ?? '',
  nextRunDate: day(r.nextRunDate),
  endDate: day(r.endDate),
});

export const mapRun = (r: RawRun): ScheduleRun => ({
  id: Number(r.id),
  runDate: day(r.runDate),
  kind: r.kind === 'manual' ? 'manual' : 'scheduled',
  status: r.status,
  error: r.error ?? null,
  recipients: r.recipients ?? [],
  rejectedRecipients: r.rejectedRecipients ?? [],
  periodFrom: day(r.periodFrom),
  periodTo: day(r.periodTo),
  attachmentBytes: r.attachmentBytes ?? null,
  sentAt: r.sentAt ?? null,
});

/** Active users who joined the company (the engine's recipient rule), named for the picker. */
export const mapUsers = (raw: unknown): OrgUser[] => {
  const list = (Array.isArray(raw) ? raw : ((raw as { users?: unknown[] } | null)?.users ?? [])) as RawUser[];
  return list
    .filter((u) => u.email && u.active !== false && u.active !== 0 && u.inviteAcceptedAt !== null)
    .map((u) => ({
      email: String(u.email).toLowerCase(),
      name: u.fullName || [u.firstName, u.lastName].filter(Boolean).join(' ') || String(u.email),
    }));
};

export const toBody = (i: ScheduleInput) => ({
  saved_report_id: Number(i.savedReportId),
  repeat: i.repeat,
  every_n: i.everyN,
  ...(i.weekday !== null ? { weekday: i.weekday } : {}),
  ...(i.dayOfMonth !== null ? { day_of_month: i.dayOfMonth } : {}),
  ...(i.secondDay !== null ? { second_day: i.secondDay } : {}),
  start_date: i.startDate,
  end_type: i.endType,
  ...(i.endDate ? { end_date: i.endDate } : {}),
  ...(i.endAfter ? { end_after: i.endAfter } : {}),
  to: i.to,
  cc: i.cc,
  ...(i.subject !== undefined ? { subject: i.subject } : {}),
  ...(i.note !== undefined ? { note: i.note } : {}),
  attach_pdf: i.attachPdf,
  attach_xlsx: i.attachXlsx,
  body_table: i.bodyTable,
});

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'report';

export const reportSchedulesEngine: ReportSchedulesSource = {
  async list(includeEnded) {
    const rows = await request<RawSchedule[]>('GET', '/api/ob/report-schedules', {
      query: includeEnded ? { include_ended: 'true' } : undefined,
    });
    return rows.map(mapSchedule);
  },
  async get(id) {
    return mapSchedule(await request<RawSchedule>('GET', '/api/ob/report-schedules/{id}', { path: { id } }));
  },
  async create(input) {
    return mapSchedule(
      await request<RawSchedule>('POST', '/api/ob/report-schedules', { body: toBody(input) }),
    );
  },
  async edit(id, input) {
    return mapSchedule(
      await request<RawSchedule>('PUT', '/api/ob/report-schedules/{id}', {
        path: { id },
        body: toBody(input),
      }),
    );
  },
  async pause(id) {
    return mapSchedule(
      await request<RawSchedule>('POST', '/api/ob/report-schedules/{id}/pause', { path: { id } }),
    );
  },
  async resume(id) {
    return mapSchedule(
      await request<RawSchedule>('POST', '/api/ob/report-schedules/{id}/resume', { path: { id } }),
    );
  },
  async end(id) {
    await request<unknown>('DELETE', '/api/ob/report-schedules/{id}', { path: { id } });
  },
  async sendNow(id, toRecipients) {
    return mapRun(
      await request<RawRun>('POST', '/api/ob/report-schedules/{id}/send-now', {
        path: { id },
        body: { to_recipients: toRecipients },
      }),
    );
  },
  async runs(id) {
    return (await request<RawRun[]>('GET', '/api/ob/report-schedules/{id}/runs', { path: { id } })).map(
      mapRun,
    );
  },
  async preview(schedule, format: AttachmentFormat) {
    const blob = await requestBlob('/api/ob/report-schedules/{id}/preview', {
      path: { id: schedule.id },
      query: { format },
    });
    return { blob, filename: `${safeName(schedule.reportName ?? 'Report')}.${format}` };
  },
  async settings() {
    const s = await request<{ allowedDomains?: string[]; schedulableReportTypes?: string[] }>(
      'GET',
      '/api/ob/report-schedules/settings',
    );
    return { allowedDomains: s.allowedDomains ?? [], schedulableReportTypes: s.schedulableReportTypes ?? [] };
  },
  async saveAllowedDomains(domains) {
    const s = await request<{ allowedDomains?: string[] }>('PUT', '/api/ob/report-schedules/settings', {
      body: { allowed_domains: domains },
    });
    return s.allowedDomains ?? domains;
  },
  async users() {
    return mapUsers(await request<unknown>('GET', '/api/users'));
  },
};
