import { ReportSchedulesService } from './ReportSchedules.service';

/** A tiny in-memory table with the Objection calls the service uses. */
function table(rows: any[] = []) {
  let nextId = rows.length + 1;
  const query = () => ({
    ...filters(rows),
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

/** orderBy / whereNot / whereIn chain, awaited for the rows or counted with resultSize. */
function filters(rows: any[]) {
  const conds: ((r: any) => boolean)[] = [];
  const chain: any = {
    orderBy: () => chain,
    whereNot: (f: string, v: unknown) => {
      conds.push((r) => r[f] !== v);
      return chain;
    },
    whereIn: (f: string, vs: unknown[]) => {
      conds.push((r) => vs.includes(r[f]));
      return chain;
    },
    resultSize: async () => rows.filter((r) => conds.every((c) => c(r))).length,
    then: (res: any, rej: any) =>
      Promise.resolve(rows.filter((r) => conds.every((c) => c(r)))).then(
        res,
        rej,
      ),
  };
  return chain;
}

const admin = { can: () => true };
const member = {
  can: (a: string, s: string) => !(a === 'manage' && s === 'all'),
};

function setup(
  over: { schedule?: any; runs?: any[]; report?: any; userId?: number } = {},
) {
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
      ...over.report,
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
  const store = new Map<string, unknown>([['userId', over.userId ?? 9]]);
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
  return { service, schedule, schedules };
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

  describe('M7.4d visibility: private saved reports', () => {
    const privateOf8 = { shared: false, createdBy: 8 };
    const input = {
      savedReportId: 3,
      repeat: 'monthly',
      everyN: 1,
      dayOfMonth: 1,
      startDate: '2027-01-01',
      to: ['owner@books.test'],
      attachXlsx: true,
    } as any;

    it("create rejects another user's private report as if it did not exist", async () => {
      const { service, schedules } = setup({ report: privateOf8 });
      await expect(service.create(input, member)).rejects.toMatchObject({
        errorType: 'SAVED_REPORT_REQUIRED',
      });
      expect(schedules.rows).toHaveLength(1);
    });

    it("create allows the creator's own private report", async () => {
      const { service } = setup({ report: privateOf8, userId: 8 });
      const out = await service.create(input, member);
      expect(out.reportName).toBe('Monthly P&L');
    });

    it("edit rejects pointing a schedule at another user's private report", async () => {
      const { service } = setup({
        report: privateOf8,
        schedule: { status: 'active', runAsUserId: 9 },
      });
      await expect(
        service.edit(1, { subject: 'New subject' }, member),
      ).rejects.toMatchObject({ errorType: 'SAVED_REPORT_REQUIRED' });
    });

    it("list and get hide the name, subject and note of a report the caller can't see", async () => {
      const { service } = setup({
        report: privateOf8,
        schedule: { note: 'Owner note' },
      });
      const [listed] = await service.list(false, member);
      const got = await service.get(1, member);
      for (const s of [listed, got]) {
        expect(s).toMatchObject({
          reportName: null,
          reportType: null,
          reportPrivate: true,
          subject: null,
          note: null,
        });
      }
    });

    it('pause and resume by an owner who can no longer see the report withhold its subject and note', async () => {
      const redacted = {
        reportName: null,
        reportPrivate: true,
        subject: null,
        note: null,
      };
      const p = setup({
        report: privateOf8,
        schedule: { status: 'active', runAsUserId: 9, note: 'Owner note' },
      });
      expect(await p.service.pause(1, member)).toMatchObject({
        status: 'paused',
        ...redacted,
      });
      const r = setup({
        report: privateOf8,
        schedule: { runAsUserId: 9, note: 'Owner note' },
      });
      expect(await r.service.resume(1, member)).toMatchObject({
        status: 'active',
        ...redacted,
      });
    });

    it('list and get show the name to the creator and to admins', async () => {
      const mine = setup({
        report: privateOf8,
        userId: 8,
        schedule: { note: 'Owner note' },
      });
      expect(await mine.service.get(1, member)).toMatchObject({
        reportName: 'Monthly P&L',
        reportPrivate: false,
        subject: 'Monthly P&L',
        note: 'Owner note',
      });
      const adm = setup({ report: privateOf8 });
      const [listed] = await adm.service.list(false, admin);
      expect(listed.reportName).toBe('Monthly P&L');
    });
  });
});
