import * as moment from 'moment';
import { ReportScheduleRunner } from './ReportScheduleRunner.service';
import { RUN_ERRORS } from './ReportSchedules.types';

/** A tiny in-memory table with the Objection calls the runner uses. */
function table(rows: any[] = [], unique?: (a: any, b: any) => boolean) {
  let nextId = rows.length + 1;
  const query = () => {
    const q: any = {
      findById: async (id: number) => rows.find((r) => r.id === id),
      findOne: (field: string | Record<string, unknown>, value?: unknown) => {
        const where: Record<string, unknown> =
          typeof field === 'string' ? { [field]: value } : field;
        const found = rows.find((r) =>
          Object.entries(where).every(([k, v]) => r[k] === v),
        );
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
      /** patch(data).where(field, [op,] value)...: a conditional update; resolves the number of rows changed. */
      patch: (data: any) => {
        const conds: ((r: any) => boolean)[] = [];
        const b: any = {
          where: (f: string, opOrValue: unknown, value?: unknown) => {
            const op = value === undefined ? '=' : opOrValue;
            const v = value === undefined ? opOrValue : value;
            conds.push((r) =>
              op === '<' ? String(r[f]) < String(v) : r[f] === v,
            );
            return b;
          },
          then: (res: any, rej: any) => {
            const hit = rows.filter((r) => conds.every((c) => c(r)));
            hit.forEach((r) => Object.assign(r, data));
            return Promise.resolve(hit.length).then(res, rej);
          },
        };
        return b;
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
  // admin: everything; member: everything except admin ("manage all").
  getAbilityForRole: (role: any) => ({
    can: (action: string, subject: string) =>
      role.slug === 'admin' ||
      (role.slug === 'member' && !(action === 'manage' && subject === 'all')),
  }),
}));

function setup(
  over: {
    mailConfigured?: boolean;
    orgEmails?: string[];
    schedule?: any;
    runs?: any[];
    policyThrows?: boolean;
    auditThrows?: (action: string) => boolean;
    report?: any;
    users?: any[];
  } = {},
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
    over.runs ?? [],
    (a, b) => a.scheduleId === b.scheduleId && a.runKey === b.runKey,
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
  const users = table(over.users ?? [owner]);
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
    policy: async () => {
      if (over.policyThrows) throw new Error('database went away');
      return {
        orgEmails: new Set(over.orgEmails ?? ['owner@books.test']),
        allowedDomains: [],
      };
    },
  };
  const clock = {
    today: async () => '2027-01-01',
    fiscalStartMonth: async () => 1,
  };
  const audit = {
    record: jest.fn(async (entry: any) => {
      if (over.auditThrows?.(entry.action)) throw new Error('audit db down');
    }),
  };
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
  return { runner, schedule, schedules, runs, mailer, renderer, audit, cls };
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

  it('a duplicate claim moves the schedule past the date without sending again', async () => {
    const { runner, schedule, mailer } = setup({
      runs: [
        {
          id: 1,
          scheduleId: 1,
          runKey: '2027-01-01',
          status: 'sent',
          createdAt: '2027-01-01 06:00:00',
        },
      ],
    });
    const out = await runner.runScheduled(schedule as any, '2027-01-01');
    expect(out.status).toBe('duplicate');
    expect(mailer.send).not.toHaveBeenCalled();
    expect(schedule).toMatchObject({
      nextRunDate: '2027-02-01',
      status: 'active',
    });
  });

  it('an exception after the claim fails the run, advances the schedule and never re-sends that date', async () => {
    const { runner, schedule, runs, mailer } = setup({ policyThrows: true });
    const copy = { ...schedule };
    const out = await runner.runScheduled(schedule as any, '2027-01-01');
    expect(out).toMatchObject({
      status: 'failed',
      error: RUN_ERRORS.RUN_INTERRUPTED,
    });
    expect(runs.rows[0]).toMatchObject({
      runKey: '2027-01-01',
      status: 'failed',
      error: RUN_ERRORS.RUN_INTERRUPTED,
    });
    expect(schedule.nextRunDate).toBe('2027-02-01');
    const again = await runner.runScheduled(copy as any, '2027-01-01');
    expect(again.status).toBe('duplicate');
    expect(mailer.send).not.toHaveBeenCalled();
    expect(runs.rows).toHaveLength(1);
  });

  it('a run row stuck in sending (worker died) is marked interrupted and does not block later dates', async () => {
    const { runner, schedule, runs, mailer } = setup({
      runs: [
        {
          id: 1,
          scheduleId: 1,
          runKey: '2027-01-01',
          status: 'sending',
          createdAt: '2000-01-01 00:00:00',
        },
      ],
    });
    const out = await runner.runScheduled(schedule as any, '2027-01-01');
    expect(out.status).toBe('duplicate');
    expect(mailer.send).not.toHaveBeenCalled();
    expect(runs.rows[0]).toMatchObject({
      status: 'failed',
      error: RUN_ERRORS.RUN_INTERRUPTED,
    });
    expect(schedule.nextRunDate).toBe('2027-02-01');
    // The next date sends normally.
    const next = await runner.runScheduled(schedule as any, '2027-02-01');
    expect(next.status).toBe('sent');
    expect(mailer.send).toHaveBeenCalledTimes(1);
  });

  it('a recent sending row (another worker mid-send) is left alone', async () => {
    const { runner, schedule, runs } = setup({
      runs: [
        {
          id: 1,
          scheduleId: 1,
          runKey: '2027-01-01',
          status: 'sending',
          createdAt: moment().format('YYYY-MM-DD HH:mm:ss'),
        },
      ],
    });
    await runner.runScheduled(schedule as any, '2027-01-01');
    expect(runs.rows[0].status).toBe('sending');
  });

  it('a late run resolves "Last month" from the actual send date, not the missed run date', async () => {
    const { runner, schedule, renderer } = setup({
      schedule: { nextRunDate: '2026-10-01' },
    });
    await runner.runScheduled(schedule as any, '2027-01-15');
    expect((renderer.render.mock.calls[0] as any)[0]).toMatchObject({
      period: { fromDate: '2026-12-01', toDate: '2026-12-31' },
      fileStem: expect.stringContaining('2027-01-15'),
    });
  });

  it('audit names the trigger: scheduler for scheduled sends', async () => {
    const { runner, schedule, audit } = setup();
    await runner.runScheduled(schedule as any, '2027-01-01');
    const sent = audit.record.mock.calls.find(
      (c: any) => c[0].action === 'report_schedule_sent',
    ) as any;
    expect(sent[0].metadata).toMatchObject({
      kind: 'scheduled',
      triggeredBy: 'scheduler',
    });
  });

  it("audit names the admin who sent to recipients now, not the schedule's owner", async () => {
    const { runner, audit, cls } = setup({ mailConfigured: false });
    cls.set('userId', 9);
    await runner.sendNow(1, true, { can: () => true });
    const failed = audit.record.mock.calls.find(
      (c: any) => c[0].action === 'report_schedule_send_failed',
    ) as any;
    expect(failed[0].metadata).toMatchObject({
      kind: 'manual',
      triggeredBy: 9,
      toCallerOnly: false,
    });
    expect(cls.get('userId')).toBe(9);
  });
  it('item 1: an audit failure after the email went out keeps the run sent with its recipients', async () => {
    const { runner, schedule, runs, mailer } = setup({
      auditThrows: (a) => a === 'report_schedule_sent',
    });
    const out = await runner.runScheduled(schedule as any, '2027-01-01');
    expect(mailer.send).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ status: 'sent', error: null });
    expect(runs.rows[0]).toMatchObject({
      status: 'sent',
      error: null,
      recipients: ['owner@books.test'],
    });
    expect(runs.rows[0].sentAt).toBeTruthy();
    expect(schedule).toMatchObject({ lastStatus: 'sent' });
  });

  it('item 1: an interrupted run still writes a send_failed audit row with kind, trigger and send date', async () => {
    const { runner, schedule, audit } = setup({ policyThrows: true });
    await runner.runScheduled(schedule as any, '2027-01-01');
    const failed = audit.record.mock.calls.find(
      (c: any) => c[0].action === 'report_schedule_send_failed',
    ) as any;
    expect(failed[0].metadata).toMatchObject({
      kind: 'scheduled',
      triggeredBy: 'scheduler',
      sendDate: '2027-01-01',
      error: RUN_ERRORS.RUN_INTERRUPTED,
    });
  });

  it('item 2: end after 3 with one interrupted-but-sent run sends exactly 3 emails', async () => {
    let first = true;
    const { runner, schedule, mailer } = setup({
      schedule: { endType: 'after_n', endAfter: 3, remainingRuns: 3 },
      auditThrows: (a) => {
        if (a !== 'report_schedule_sent' || !first) return false;
        first = false;
        return true;
      },
    });
    for (const day of ['2027-01-01', '2027-02-01', '2027-03-01']) {
      expect(schedule.status).toBe('active');
      await runner.runScheduled({ ...schedule } as any, day);
    }
    expect(mailer.send).toHaveBeenCalledTimes(3);
    expect(schedule).toMatchObject({
      remainingRuns: 0,
      status: 'ended',
      nextRunDate: null,
    });
  });

  it('item 3: send now that is interrupted marks its row failed, audits it and throws a clean error', async () => {
    const { runner, runs, audit, cls } = setup({ policyThrows: true });
    cls.set('userId', 7);
    await expect(
      runner.sendNow(1, true, { can: () => true }),
    ).rejects.toMatchObject({ errorType: 'SEND_INTERRUPTED' });
    expect(runs.rows[0]).toMatchObject({
      kind: 'manual',
      status: 'failed',
      error: RUN_ERRORS.RUN_INTERRUPTED,
    });
    const failed = audit.record.mock.calls.find(
      (c: any) => c[0].action === 'report_schedule_send_failed',
    ) as any;
    expect(failed[0].metadata).toMatchObject({
      kind: 'manual',
      triggeredBy: 7,
    });
  });

  it('item 4: a worker that loses the claim does not revive a schedule ended or paused meanwhile', async () => {
    const claimed = {
      id: 1,
      scheduleId: 1,
      runKey: '2027-01-01',
      status: 'sent',
      createdAt: '2027-01-01 06:00:00',
    };
    const ended = setup({ runs: [{ ...claimed }] });
    const staleEnded = { ...ended.schedule };
    Object.assign(ended.schedule, { status: 'ended', nextRunDate: null });
    await ended.runner.runScheduled(staleEnded as any, '2027-01-01');
    expect(ended.schedule).toMatchObject({
      status: 'ended',
      nextRunDate: null,
    });

    const paused = setup({ runs: [{ ...claimed }] });
    const stalePaused = { ...paused.schedule };
    paused.schedule.status = 'paused';
    await paused.runner.runScheduled(stalePaused as any, '2027-01-01');
    expect(paused.schedule).toMatchObject({
      status: 'paused',
      nextRunDate: '2027-01-01',
    });

    // Another worker already moved it on: leave its date alone.
    const moved = setup({ runs: [{ ...claimed }] });
    const staleMoved = { ...moved.schedule };
    moved.schedule.nextRunDate = '2027-03-01';
    await moved.runner.runScheduled(staleMoved as any, '2027-01-01');
    expect(moved.schedule.nextRunDate).toBe('2027-03-01');
  });

  describe('M7.4d visibility: private saved reports', () => {
    const member = {
      can: (a: string, s: string) => !(a === 'manage' && s === 'all'),
    };
    const memberOwner = { ...owner, role: { slug: 'member', permissions: [] } };
    const other = {
      ...owner,
      systemUserId: 9,
      email: 'other@books.test',
      role: { slug: 'member', permissions: [] },
    };
    const privateOf8 = { shared: false, createdBy: 8 };

    it("a scheduled run does not send another user's private report; it is skipped and paused", async () => {
      const { runner, schedule, mailer, runs } = setup({
        report: privateOf8,
        users: [memberOwner],
      });
      const out = await runner.runScheduled(schedule as any, '2027-01-01');
      expect(out).toMatchObject({
        status: 'skipped',
        error: RUN_ERRORS.REPORT_NOT_VISIBLE,
      });
      expect(mailer.send).not.toHaveBeenCalled();
      expect(runs.rows[0].status).toBe('skipped');
      expect(schedule).toMatchObject({
        status: 'paused',
        lastError: RUN_ERRORS.REPORT_NOT_VISIBLE,
      });
    });

    it("the owner's own private report still sends", async () => {
      const { runner, schedule, mailer } = setup({
        report: { shared: false, createdBy: 7 },
        users: [memberOwner],
      });
      const out = await runner.runScheduled(schedule as any, '2027-01-01');
      expect(out.status).toBe('sent');
      expect(mailer.send).toHaveBeenCalledTimes(1);
    });

    it("preview of a schedule on someone else's private report is a 404", async () => {
      const { runner, renderer, cls } = setup({ report: privateOf8 });
      cls.set('userId', 9);
      await expect(
        runner.preview(1, 'xlsx', undefined, member),
      ).rejects.toMatchObject({ errorType: 'SAVED_REPORT_NOT_FOUND' });
      expect(renderer.render).not.toHaveBeenCalled();
    });

    it("send now (to me) of someone else's private report is a 404 and claims nothing", async () => {
      const { runner, mailer, runs, cls } = setup({
        report: privateOf8,
        users: [owner, other],
      });
      cls.set('userId', 9);
      await expect(runner.sendNow(1, false, member)).rejects.toMatchObject({
        errorType: 'SAVED_REPORT_NOT_FOUND',
      });
      expect(runs.rows).toHaveLength(0);
      expect(mailer.send).not.toHaveBeenCalled();
    });
  });

  it('TOCTOU: a schedule paused while it was sending is not resurrected; only the last run is recorded', async () => {
    const { runner, schedule, schedules, mailer } = setup();
    const snapshot = { ...schedule };
    mailer.send.mockImplementation(async () => {
      schedules.rows[0].status = 'paused';
    });
    const out = await runner.runScheduled(snapshot as any, '2027-01-01');
    expect(out.status).toBe('sent');
    expect(schedule).toMatchObject({
      status: 'paused',
      nextRunDate: '2027-01-01',
      lastStatus: 'sent',
      lastError: null,
    });
    expect(schedule).toHaveProperty('lastRunAt');
  });

  it('TOCTOU: a schedule edited (new date) while it was sending keeps the edit', async () => {
    const { runner, schedule, schedules, mailer } = setup();
    const snapshot = { ...schedule };
    mailer.send.mockImplementation(async () => {
      schedules.rows[0].nextRunDate = '2027-01-15';
    });
    await runner.runScheduled(snapshot as any, '2027-01-01');
    expect(schedule).toMatchObject({
      status: 'active',
      nextRunDate: '2027-01-15',
      lastStatus: 'sent',
    });
  });
});
