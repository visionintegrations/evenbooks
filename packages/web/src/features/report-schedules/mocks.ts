/**
 * In-memory report schedules for "Explore with sample data". Invented names and addresses; nothing is ever
 * emailed. The same recipient rule as the engine applies, so the form's checks can be tried out.
 */
import { ds } from '@/data/source';
import { todayIso } from '@/lib/dates';
import { checkRecipient, firstRunOnOrAfter, presetOf } from './logic';
import type {
  OrgUser,
  ReportSchedule,
  ReportSchedulesSource,
  ScheduleInput,
  ScheduleRun,
  ScheduleSettings,
} from './types';

export const SAMPLE_USERS: OrgUser[] = [
  { email: 'alex.morgan@example.com', name: 'Alex Morgan' },
  { email: 'jordan.blake@example.com', name: 'Jordan Blake' },
  { email: 'priya.natarajan@example.com', name: 'Priya Natarajan' },
];

export const SAMPLE_SCHEDULABLE = [
  'profit-and-loss',
  'profit-and-loss-by-month',
  'balance-sheet',
  'trial-balance',
  'statement-of-cash-flows',
  'ar-aging-summary',
  'ap-aging-summary',
];

const SAMPLE_USER_ID = 1;
const settings: ScheduleSettings = {
  allowedDomains: ['tallyandco.example'],
  schedulableReportTypes: SAMPLE_SCHEDULABLE,
};

const seed = (): ReportSchedule[] => [
  {
    id: 1,
    savedReportId: 'sample-1',
    reportName: 'Owner P&L, last month',
    reportType: 'profit-and-loss',
    repeat: 'monthly',
    repeatLabel: 'Every month',
    everyN: 1,
    weekday: null,
    dayOfMonth: 2,
    secondDay: null,
    startDate: '2026-01-02',
    nextRunDate: firstRunOnOrAfter(
      {
        repeat: 'monthly',
        everyN: 1,
        weekday: null,
        dayOfMonth: 2,
        secondDay: null,
        startDate: '2026-01-02',
        endType: 'none',
        endDate: null,
        endAfter: null,
      },
      todayIso(),
    ),
    endType: 'none',
    endDate: null,
    endAfter: null,
    remainingRuns: null,
    to: ['alex.morgan@example.com', 'books@tallyandco.example'],
    cc: [],
    subject: 'Owner P&L, last month (scheduled report)',
    note: 'Monthly numbers for the owners’ meeting.',
    attachPdf: true,
    attachXlsx: true,
    bodyTable: false,
    runAsUserId: SAMPLE_USER_ID,
    status: 'active',
    emailStatus: 'on',
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
  },
];

let schedules = seed();
let runs = new Map<number, ScheduleRun[]>();
let nextId = 2;
let nextRunId = 1;

export function resetReportSchedulesSample(): void {
  schedules = seed();
  runs = new Map();
  nextId = 2;
  nextRunId = 1;
  settings.allowedDomains = ['tallyandco.example'];
}

const latency = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 30));
const find = (id: number) => {
  const s = schedules.find((x) => x.id === id);
  if (!s) throw new Error('That schedule no longer exists.');
  return s;
};

const repeatLabel = (i: Pick<ScheduleInput, 'repeat' | 'everyN'>) => {
  if (i.repeat === 'semi_monthly') return 'Twice a month';
  const unit = { daily: 'day', weekly: 'week', monthly: 'month' }[i.repeat];
  return i.everyN === 1 ? `Every ${unit}` : `Every ${i.everyN} ${unit}s`;
};

const checkAll = (input: ScheduleInput) => {
  for (const email of [...input.to, ...input.cc]) {
    const res = checkRecipient(email, SAMPLE_USERS, settings.allowedDomains);
    if (!res.ok) throw new Error(res.error);
  }
};

async function reportOf(savedReportId: string, fallback?: ReportSchedule) {
  const saved = (await ds().savedReports()).find((r) => r.id === savedReportId);
  if (saved) {
    const preset = presetOf(saved.options, saved.reportType);
    if (preset === 'all' || preset.startsWith('since_') || preset.startsWith('next_'))
      throw new Error('This report’s date range can’t move with each send. Pick a range like “Last month”.');
    return { reportName: saved.name, reportType: saved.reportType };
  }
  if (fallback && fallback.savedReportId === savedReportId)
    return { reportName: fallback.reportName, reportType: fallback.reportType };
  throw new Error('Choose a custom report to email.');
}

const build = (
  input: ScheduleInput,
  base: Partial<ReportSchedule>,
  report: { reportName: string | null; reportType: string | null },
): ReportSchedule => {
  const today = todayIso();
  return {
    id: base.id ?? nextId++,
    ...input,
    subject: input.subject ?? base.subject ?? '',
    note: input.note ?? base.note ?? null,
    ...report,
    repeatLabel: repeatLabel(input),
    nextRunDate: firstRunOnOrAfter(input, today),
    remainingRuns: input.endType === 'after_n' ? input.endAfter : null,
    runAsUserId: SAMPLE_USER_ID,
    status: base.status ?? 'active',
    emailStatus: base.status === 'paused' ? 'paused' : 'on',
    lastRunAt: base.lastRunAt ?? null,
    lastStatus: base.lastStatus ?? null,
    lastError: base.lastError ?? null,
  };
};

export const reportSchedulesSample: ReportSchedulesSource = {
  async list(includeEnded) {
    return latency(schedules.filter((s) => includeEnded || s.status !== 'ended'));
  },
  async get(id) {
    return latency(find(id));
  },
  async create(input) {
    checkAll(input);
    const report = await reportOf(input.savedReportId);
    const row = build(input, {}, report);
    schedules = [...schedules, row];
    return latency(row);
  },
  async edit(id, input) {
    const current = find(id);
    if (current.status === 'ended') throw new Error('This schedule has ended.');
    checkAll(input);
    const report = await reportOf(input.savedReportId, current);
    const row = build(input, current, report);
    schedules = schedules.map((s) => (s.id === id ? row : s));
    return latency(row);
  },
  async pause(id) {
    const s = find(id);
    s.status = 'paused';
    s.emailStatus = 'paused';
    return latency(s);
  },
  async resume(id) {
    const s = find(id);
    s.status = 'active';
    s.emailStatus = 'on';
    s.nextRunDate = firstRunOnOrAfter(s, todayIso());
    return latency(s);
  },
  async end(id) {
    const s = find(id);
    s.status = 'ended';
    s.emailStatus = 'ended';
    s.nextRunDate = null;
    return latency(undefined);
  },
  async sendNow(id, toRecipients) {
    const s = find(id);
    if (s.status === 'ended') throw new Error('This schedule has ended.');
    const today = todayIso();
    const run: ScheduleRun = {
      id: nextRunId++,
      runDate: today,
      kind: 'manual',
      status: 'sent',
      error: null,
      recipients: toRecipients ? [...s.to, ...s.cc] : [SAMPLE_USERS[0]!.email],
      rejectedRecipients: [],
      periodFrom: today.slice(0, 8) + '01',
      periodTo: today,
      attachmentBytes: 18_432,
      sentAt: new Date().toISOString(),
    };
    runs.set(id, [run, ...(runs.get(id) ?? [])]);
    s.lastRunAt = run.sentAt;
    s.lastStatus = 'sent';
    s.lastError = null;
    return latency(run);
  },
  async runs(id) {
    find(id);
    return latency(runs.get(id) ?? []);
  },
  async preview(schedule, format) {
    const text = [
      `${schedule.reportName ?? 'Report'} (sample data)`,
      '',
      'This is a stand-in file from the sample company. Sign in to a company to download the real',
      `${format === 'pdf' ? 'PDF' : 'spreadsheet'} attachment exactly as the next email would carry it.`,
    ].join('\n');
    return {
      blob: new Blob([text], { type: 'text/plain' }),
      filename: `${schedule.reportName ?? 'Report'} (sample ${format}).txt`,
    };
  },
  async settings() {
    return latency(settings);
  },
  async saveAllowedDomains(domains) {
    settings.allowedDomains = [...new Set(domains)];
    return latency(settings.allowedDomains);
  },
  async users() {
    return latency(SAMPLE_USERS);
  },
};
