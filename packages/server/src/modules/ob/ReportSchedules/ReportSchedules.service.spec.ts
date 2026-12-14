import { ReportSchedulesService } from './ReportSchedules.service';

/** A tiny in-memory table with the Objection calls the service uses. */
function table(rows: any[] = []) {
  let nextId = rows.length + 1;
  const query = () => ({
    findById: async (id: number) => rows.find((r) => r.id === id),
    findOne: async (where: Record<string, unknown>) =>
      rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)),
    insertAndFetch: async (data: any) => {
      const row = { id: nextId++, ...data };
      rows.push(row);
      return row;
    },
    patchAndFetchById: async (id: number, patch: any) => {
      const row = rows.find((r) => r.id === id);
      Object.assign(row, patch);
      return row;
    },
  });
  return Object.assign(() => ({ query }), { rows });
}

const admin = { can: () => true };

function setup(over: { schedule?: any; runs?: any[] } = {}) {
  const schedule = {
    id: 1,
    savedReportId: 3,
    repeatType: 'monthly',
    everyN: 1,
    weekday: null,
    dayOfMonth: 1,
    secondDay: null,
    startDate: '2027-01-01',
    nextRunDate: '2027-02-01',
    endType: 'none',
    endDate: null,
    endAfter: null,
    remainingRuns: null,
    toRecipients: ['owner@books.test'],
    ccRecipients: [],
    subject: 'Monthly P&L',
    note: null,
    attachPdf: false,
    attachXlsx: true,
    bodyTable: false,
    runAsUserId: 7,
    status: 'paused',
    ...over.schedule,
  };
  const schedules = table([schedule]);
  const runs = table(
    over.runs ?? [
      { id: 1, scheduleId: 1, runKey: '2027-01-01', status: 'sent' },
    ],
  );
  const reports = table([
    {
      id: 3,
      name: 'Monthly P&L',
      reportType: 'profit-and-loss',
      options: { period: 'last_month' },
    },
  ]);
  const settings = {
    policy: async () => ({
      orgEmails: new Set(['owner@books.test']),
      allowedDomains: [],
    }),
  };
  const clock = { today: async () => '2027-01-01' };
  const audit = { record: jest.fn(async () => undefined) };
  const store = new Map<string, unknown>([['userId', 9]]);
  const cls = { get: (k: string) => store.get(k) };
  const service = new ReportSchedulesService(
    schedules as any,
    runs as any,
    reports as any,
    settings as any,
    clock as any,
    audit as any,
    cls as any,
  );
  return { service, schedule };
}

describe('M7.4e ReportSchedulesService', () => {
  it('resume on a date that already sent moves to the next date (no endless duplicate)', async () => {
    const { service, schedule } = setup();
    await service.resume(1, admin);
    expect(schedule).toMatchObject({
      status: 'active',
      nextRunDate: '2027-02-01',
    });
  });

  it('resume on a run date with no send yet keeps today', async () => {
    const { service, schedule } = setup({ runs: [] });
    await service.resume(1, admin);
    expect(schedule.nextRunDate).toBe('2027-01-01');
  });

  it('resume by an admin keeps the owner (no ownership transfer)', async () => {
    const { service, schedule } = setup();
    await service.resume(1, admin);
    expect(schedule.runAsUserId).toBe(7);
  });

  it('a recurrence edit on a date that already sent skips that date', async () => {
    const { service, schedule } = setup({ schedule: { status: 'active' } });
    await service.edit(1, { repeat: 'daily', everyN: 1 }, admin);
    expect(schedule).toMatchObject({
      repeatType: 'daily',
      nextRunDate: '2027-01-02',
      runAsUserId: 9,
    });
  });
});
