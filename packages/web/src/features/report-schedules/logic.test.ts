import { describe, expect, it } from 'vitest';
import { canWith } from '@/lib/permissions';
import { ApiError } from '@/lib/api/errors';
import {
  cadenceText,
  canManageSchedule,
  checkRecipient,
  draftToInput,
  editInput,
  emptyDraft,
  firstRunOnOrAfter,
  normalizeDomain,
  normalizeEmail,
  optionsFromSearch,
  parseScheduleSearch,
  periodSupported,
  saveErrorOf,
  scheduleAbilities,
  splitAddresses,
  upcomingDates,
  type ScheduleDraft,
} from './logic';
import { mapRun, mapSchedule, mapUsers, toBody } from './engine';
import type { Recurrence, ReportSchedule } from './types';

const rec = (r: Partial<Recurrence>): Recurrence => ({
  repeat: 'monthly',
  everyN: 1,
  weekday: null,
  dayOfMonth: null,
  secondDay: null,
  startDate: '2027-01-01',
  endType: 'none',
  endDate: null,
  endAfter: null,
  ...r,
});

const users = [{ email: 'owner@example.com', name: 'Owner' }];
const ctx = { today: '2027-01-10', users, allowedDomains: ['firm.example'], isNew: true };

describe('next send dates', () => {
  it('clamps a monthly day to the month end, including leap February', () => {
    expect(firstRunOnOrAfter(rec({ dayOfMonth: 31 }), '2028-02-02')).toBe('2028-02-29');
    expect(firstRunOnOrAfter(rec({ dayOfMonth: 31 }), '2027-02-02')).toBe('2027-02-28');
  });
  it('counts every n months from the start month', () => {
    expect(upcomingDates(rec({ everyN: 2, dayOfMonth: 5 }), '2027-01-10', 3)).toEqual([
      '2027-03-05',
      '2027-05-05',
      '2027-07-05',
    ]);
  });
  it('weekly lands on the chosen weekday', () => {
    // 2027-01-01 is a Friday; Monday = 1.
    expect(upcomingDates(rec({ repeat: 'weekly', weekday: 1 }), '2027-01-01', 2)).toEqual([
      '2027-01-04',
      '2027-01-11',
    ]);
  });
  it('twice a month uses both days', () => {
    expect(
      upcomingDates(rec({ repeat: 'semi_monthly', dayOfMonth: 1, secondDay: 15 }), '2027-01-02', 3),
    ).toEqual(['2027-01-15', '2027-02-01', '2027-02-15']);
  });
  it('stops at the end date and after n sends', () => {
    expect(upcomingDates(rec({ repeat: 'daily', endType: 'after_n', endAfter: 2 }), '2027-01-01', 5)).toEqual(
      ['2027-01-01', '2027-01-02'],
    );
    expect(
      upcomingDates(rec({ repeat: 'daily', endType: 'on_date', endDate: '2027-01-02' }), '2027-01-01', 5),
    ).toEqual(['2027-01-01', '2027-01-02']);
  });
  it('describes the cadence', () => {
    expect(cadenceText(rec({ dayOfMonth: 31 }))).toBe('Every month on the last day');
    expect(cadenceText(rec({ repeat: 'weekly', everyN: 2, weekday: 1 }))).toBe('Every 2 weeks on Monday');
    expect(cadenceText(rec({ repeat: 'semi_monthly', dayOfMonth: 1, secondDay: 15 }))).toBe(
      'Twice a month on the 1st and the 15th',
    );
  });
});

describe('recipient policy', () => {
  it('allows company users and exact allowed domains only', () => {
    expect(checkRecipient(' Owner@Example.com ', users, [])).toEqual({
      ok: true,
      email: 'owner@example.com',
    });
    expect(checkRecipient('cpa@firm.example', users, ['firm.example'])).toMatchObject({ ok: true });
    const sub = checkRecipient('cpa@mail.firm.example', users, ['firm.example']);
    expect(sub.ok).toBe(false);
    const outside = checkRecipient('someone@elsewhere.example', users, ['firm.example']);
    expect(outside).toMatchObject({ ok: false });
    expect(!outside.ok && outside.error).toContain('isn’t an allowed domain');
    expect(checkRecipient('not-an-address', users, [])).toMatchObject({ ok: false });
  });
  it('splits pasted lists and normalises domains', () => {
    expect(splitAddresses('a@x.io, b@y.io;c@z.io')).toEqual(['a@x.io', 'b@y.io', 'c@z.io']);
    expect(normalizeDomain('@Firm.Example')).toBe('firm.example');
    expect(normalizeDomain('cpa@firm.example')).toBeNull();
  });
  it('takes a plain dot-atom local part only', () => {
    expect(normalizeEmail("first.o'neil+tag@x.io")).toBe("first.o'neil+tag@x.io");
    for (const bad of ['a%b@x.io', 'a!b@x.io', 'a/b@x.io', '.a@x.io', 'a.@x.io', 'a..b@x.io']) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
});

describe('draft to engine body', () => {
  const draft = (patch: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
    ...emptyDraft('2027-01-10', '7', 'Owner P&L'),
    to: ['owner@example.com'],
    ...patch,
  });

  it('builds the body for a monthly schedule', () => {
    const res = draftToInput(draft({ dayOfMonth: 2, cc: ['cpa@firm.example'] }), ctx);
    expect('input' in res && res.input).toMatchObject({
      savedReportId: '7',
      repeat: 'monthly',
      everyN: 1,
      dayOfMonth: 2,
      weekday: null,
      to: ['owner@example.com'],
      cc: ['cpa@firm.example'],
      subject: 'Owner P&L (scheduled report)',
      attachPdf: true,
    });
    if (!('input' in res)) throw new Error('expected input');
    expect(toBody(res.input)).toMatchObject({
      saved_report_id: 7,
      every_n: 1,
      day_of_month: 2,
      start_date: '2027-01-10',
      end_type: 'none',
      attach_pdf: true,
      attach_xlsx: false,
      body_table: false,
    });
    expect(toBody(res.input)).not.toHaveProperty('weekday');
  });

  it('an edit of a schedule on a private report never sends its withheld subject or note', () => {
    const res = draftToInput(draft({ note: '' }), ctx);
    if (!('input' in res)) throw new Error('expected input');
    const hidden = toBody(editInput(res.input, { reportPrivate: true }));
    expect(hidden).not.toHaveProperty('subject');
    expect(hidden).not.toHaveProperty('note');
    expect(hidden).toMatchObject({ saved_report_id: 7 });
    const shown = toBody(editInput(res.input, { reportPrivate: false }));
    expect(shown).toMatchObject({ subject: 'Owner P&L (scheduled report)', note: '' });
  });

  it('refuses outside recipients, missing formats and bad ends', () => {
    const res = draftToInput(
      draft({
        to: ['someone@elsewhere.example'],
        attachPdf: false,
        endType: 'after_n',
        endAfter: '0',
        startDate: '2027-01-01',
      }),
      ctx,
    );
    expect('errors' in res && res.errors).toMatchObject({
      to: expect.stringContaining('someone@elsewhere.example'),
      format: expect.any(String),
      endAfter: expect.any(String),
      startDate: 'The start date can’t be in the past.',
    });
    expect(draftToInput(draft({ to: [] }), ctx)).toMatchObject({
      errors: { to: 'Add at least one recipient.' },
    });
    expect(draftToInput(draft({ repeat: 'semi_monthly', dayOfMonth: 15, secondDay: 10 }), ctx)).toMatchObject(
      { errors: { secondDay: expect.any(String) } },
    );
  });

  it('keeps an old start date when editing', () => {
    expect(draftToInput(draft({ startDate: '2026-06-01' }), { ...ctx, isNew: false })).toHaveProperty(
      'input',
    );
  });
});

describe('periods, roles, errors and search', () => {
  it('only schedules periods that move with the send date', () => {
    expect(periodSupported({ period: 'last_month' }, 'profit-and-loss')).toBe(true);
    expect(periodSupported({ period: 'all' }, 'profit-and-loss')).toBe(false);
    expect(periodSupported({ period: 'since_30_days' }, 'profit-and-loss')).toBe(false);
    expect(periodSupported({ from: '2026-01-01', to: '2026-12-31' }, 'profit-and-loss')).toBe(true);
    expect(periodSupported({}, 'balance-sheet')).toBe(true);
  });

  it('maps abilities: admin manages any schedule, others only their own', () => {
    const admin = scheduleAbilities(canWith([{ subject: 'all', action: 'manage' }]));
    const staff = scheduleAbilities(canWith([{ subject: 'Report', action: 'schedule-reports' }]));
    const viewer = scheduleAbilities(canWith([{ subject: 'Report', action: 'view' }]));
    expect(admin).toEqual({ use: true, admin: true });
    expect(staff).toEqual({ use: true, admin: false });
    expect(viewer.use).toBe(false);
    const s = { runAsUserId: 4 } as ReportSchedule;
    expect(canManageSchedule(s, staff, 4)).toBe(true);
    expect(canManageSchedule(s, staff, 5)).toBe(false);
    expect(canManageSchedule(s, admin, 5)).toBe(true);
  });

  it('turns engine refusals into form messages', () => {
    expect(saveErrorOf(new ApiError('x', 400, ['RECIPIENT_NOT_ALLOWED']))).toMatchObject({ field: 'to' });
    expect(saveErrorOf(new ApiError('Plain', 400, []))).toEqual({ message: 'Plain' });
  });

  it('parses the form search and drops drill/saved from viewer options', () => {
    expect(parseScheduleSearch({ saved: '12', report: 'Bad Key!', opts: '{"period":"last_month"}' })).toEqual(
      {
        saved: '12',
        opts: '{"period":"last_month"}',
      },
    );
    expect(optionsFromSearch('{"period":"last_month","saved":"3","drill":{"a":1}}')).toEqual({
      period: 'last_month',
    });
    expect(optionsFromSearch('not json')).toEqual({});
  });
});

describe('engine wire mapping', () => {
  it('maps a schedule, a run and the users list', () => {
    const s = mapSchedule({
      id: 3,
      savedReportId: 9,
      startDate: '2027-01-01T00:00:00.000Z',
      nextRunDate: '2027-02-01',
      endDate: null,
      everyN: 1,
      to: ['a@b.example'],
      cc: null,
      note: null,
    } as unknown as Parameters<typeof mapSchedule>[0]);
    expect(s).toMatchObject({ id: 3, savedReportId: '9', startDate: '2027-01-01', cc: [] });
    expect(
      mapRun({ id: 1, status: 'sent', kind: 'manual', periodFrom: '2027-01-01T00:00:00Z' }),
    ).toMatchObject({ kind: 'manual', periodFrom: '2027-01-01', recipients: [], rejectedRecipients: [] });
    expect(
      mapUsers([
        {
          email: 'A@x.example',
          firstName: 'Ann',
          lastName: 'Lee',
          active: true,
          inviteAcceptedAt: '2026-01-01',
        },
        { email: 'b@x.example', active: false },
        { email: 'c@x.example', active: true, inviteAcceptedAt: null },
      ]),
    ).toEqual([{ email: 'a@x.example', name: 'Ann Lee' }]);
  });
});
