import { ReportScheduleRunner } from './ReportScheduleRunner.service';
import { RUN_ERRORS } from './ReportSchedules.types';

/** A tiny in-memory table with the Objection calls the runner uses. */
function table(rows: any[] = [], unique?: (a: any, b: any) => boolean) {
  let nextId = rows.length + 1;
  const query = () => {
    const q: any = {
      findById: async (id: number) => rows.find((r) => r.id === id),
      findOne: (field: string, value: unknown) => {
        const found = rows.find((r) => r[field] === value);
        const chain: any = Promise.resolve(found);
        chain.withGraphFetched = () => Promise.resolve(found);
        return chain;
      },
      insertAndFetch: async (data: any) => {
        if (unique && rows.some((r) => unique(r, data))) {
          const err: any = new Error('dup');
          err.name = 'UniqueViolationError';
          throw err;
        }
        const row = { id: nextId++, ...data };
        rows.push(row);
        return row;
      },
      patchAndFetchById: async (id: number, patch: any) => {
        const row = rows.find((r) => r.id === id);
        Object.assign(row, patch);
        return row;
      },
    };
    return q;
  };
  return Object.assign(() => ({ query }), { rows });
}

const owner = {
  systemUserId: 7,
  email: 'owner@books.test',
  active: true,
  inviteAcceptedAt: new Date(),
  role: { slug: 'admin', permissions: [] },
};

jest.mock('@/modules/Roles/TenantAbilities', () => ({
  getAbilityForRole: (role: any) => ({
    can: () => role.slug === 'admin',
  }),
}));

function setup(
  over: { mailConfigured?: boolean; orgEmails?: string[]; schedule?: any } = {},
) {
  const schedule = {
    id: 1,
    savedReportId: 3,
    repeatType: 'monthly',
    everyN: 1,
    dayOfMonth: 1,
    startDate: '2027-01-01',
    nextRunDate: '2027-01-01',
    endType: 'none',
    remainingRuns: null,
    toRecipients: ['owner@books.test'],
    ccRecipients: [],
    subject: 'Monthly P&L',
    attachPdf: false,
    attachXlsx: true,
    bodyTable: false,
    runAsUserId: 7,
    status: 'active',
    ...over.schedule,
  };
  const schedules = table([schedule]);
  const runs = table(
    [],
    (a, b) => a.scheduleId === b.scheduleId && a.runKey === b.runKey,
  );
  const reports = table([
    {
      id: 3,
      name: 'Monthly P&L',
      reportType: 'profit-and-loss',
      options: { period: 'last_month' },
    },
  ]);
  const users = table([owner]);
  const mailer = {
    isConfigured: () => over.mailConfigured ?? true,
    send: jest.fn(async () => undefined),
  };
  const renderer = {
    render: jest.fn(async () => ({
      attachments: [
        {
          filename: 'Monthly PL 2027-01-01.xlsx',
          content: Buffer.from('xlsx'),
        },
      ],
      bytes: 4,
    })),
  };
  const settings = {
    policy: async () => ({
      orgEmails: new Set(over.orgEmails ?? ['owner@books.test']),
      allowedDomains: [],
    }),
  };
  const clock = {
    today: async () => '2027-01-01',
    fiscalStartMonth: async () => 1,
  };
  const audit = { record: jest.fn(async () => undefined) };
  const store = new Map<string, unknown>();
  const cls = {
    get: (k: string) => store.get(k),
    set: (k: string, v: unknown) => store.set(k, v),
  };
  const runner = new ReportScheduleRunner(
    schedules as any,
    runs as any,
    reports as any,
    users as any,
    settings as any,
    clock as any,
    mailer as any,
    renderer as any,
    audit as any,
    cls as any,
  );
  return { runner, schedule, schedules, runs, mailer, renderer, audit };
}

describe('M7.4e ReportScheduleRunner', () => {
  it('AR7: the same schedule and date sends once (second claim is a duplicate)', async () => {
    const { runner, schedule, runs, mailer } = setup();
    const copy = { ...schedule };
    const first = await runner.runScheduled(schedule as any, '2027-01-01');
    const second = await runner.runScheduled(copy as any, '2027-01-01');
    expect(first.status).toBe('sent');
    expect(second.status).toBe('duplicate');
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(runs.rows).toHaveLength(1);
    expect(runs.rows[0]).toMatchObject({
      runKey: '2027-01-01',
      status: 'sent',
    });
  });

  it('resolves the saved period on the run date and advances the schedule', async () => {
    const { runner, schedule, renderer, runs } = setup();
    await runner.runScheduled(schedule as any, '2027-01-01');
    expect((renderer.render.mock.calls[0] as any)[0].period).toEqual({
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      preset: 'last_month',
    });
    expect(runs.rows[0]).toMatchObject({
      periodFrom: '2026-12-01',
      periodTo: '2026-12-31',
    });
    expect(schedule).toMatchObject({
      nextRunDate: '2027-02-01',
      status: 'active',
      lastStatus: 'sent',
    });
  });

  it('Decision 2 at send time: a recipient no longer allowed is dropped and audit-logged', async () => {
    const { runner, schedule, mailer, audit, runs } = setup({
      schedule: { toRecipients: ['owner@books.test', 'left@books.test'] },
    });
    await runner.runScheduled(schedule as any, '2027-01-01');
    expect((mailer.send.mock.calls[0] as any)[0].to).toEqual([
      'owner@books.test',
    ]);
    expect(runs.rows[0].rejectedRecipients).toEqual([
      { email: 'left@books.test', reason: 'not_allowed' },
    ]);
    expect(audit.record.mock.calls.map((c: any) => c[0].action)).toContain(
      'report_schedule_recipients_rejected',
    );
  });

  it('with nobody allowed left, the run fails and nothing is sent', async () => {
    const { runner, schedule, mailer, runs } = setup({ orgEmails: [] });
    const out = await runner.runScheduled(schedule as any, '2027-01-01');
    expect(out).toMatchObject({
      status: 'failed',
      error: RUN_ERRORS.RECIPIENTS_NOT_ALLOWED,
    });
    expect(mailer.send).not.toHaveBeenCalled();
    expect(runs.rows[0].status).toBe('failed');
  });

  it('SMTP not configured: run fails MAIL_NOT_CONFIGURED, schedule stays active', async () => {
    const { runner, schedule, renderer } = setup({ mailConfigured: false });
    const out = await runner.runScheduled(schedule as any, '2027-01-01');
    expect(out.error).toBe(RUN_ERRORS.MAIL_NOT_CONFIGURED);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(schedule).toMatchObject({
      status: 'active',
      nextRunDate: '2027-02-01',
    });
  });

  it('owner deactivated: skipped and the schedule pauses', async () => {
    const { runner, schedule, mailer } = setup();
    owner.active = false;
    try {
      const out = await runner.runScheduled(schedule as any, '2027-01-01');
      expect(out).toMatchObject({
        status: 'skipped',
        error: RUN_ERRORS.OWNER_NOT_ACTIVE,
      });
      expect(schedule.status).toBe('paused');
      expect(mailer.send).not.toHaveBeenCalled();
    } finally {
      owner.active = true;
    }
  });

  it('end after n counts sent emails and then ends', async () => {
    const { runner, schedule } = setup({
      schedule: { endType: 'after_n', endAfter: 1, remainingRuns: 1 },
    });
    await runner.runScheduled(schedule as any, '2027-01-01');
    expect(schedule).toMatchObject({
      remainingRuns: 0,
      status: 'ended',
      nextRunDate: null,
    });
  });

  it('missed dates are not replayed: the next date is after today', async () => {
    const { runner, schedule, mailer } = setup({
      schedule: { nextRunDate: '2026-10-01' },
    });
    await runner.runScheduled(schedule as any, '2027-01-15');
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(schedule.nextRunDate).toBe('2027-02-01');
  });

  it('every send is audit-logged with its recipients', async () => {
    const { runner, schedule, audit } = setup();
    await runner.runScheduled(schedule as any, '2027-01-01');
    const sent = audit.record.mock.calls.find(
      (c: any) => c[0].action === 'report_schedule_sent',
    ) as any;
    expect(sent[0]).toMatchObject({
      subject: 'ReportSchedule',
      subjectId: 1,
      metadata: expect.objectContaining({ recipients: ['owner@books.test'] }),
    });
  });
});
