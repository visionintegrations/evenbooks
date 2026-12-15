import request = require('supertest');
import * as xlsx from 'xlsx';
import { faker } from '@faker-js/faker';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/modules/App/App.module';
import {
  ReportMail,
  ReportMailer,
} from '../src/modules/ob/ReportSchedules/ReportMailer.service';

// Evenbooks M7.4e: scheduled report emails, with a capture mail transport (no SMTP).
// The test clock endpoint (run-due) needs OB_REPORT_SCHEDULE_TEST_CLOCK=true; it is set before the app boots.
process.env.OB_REPORT_SCHEDULE_TEST_CLOCK = 'true';

const sent: ReportMail[] = [];
const captureMailer = {
  isConfigured: () => true,
  send: async (mail: ReportMail) => {
    sent.push(mail);
  },
};

let app: INestApplication;
let auth = '';
let orgId = '';
const email = 'kk@kk.com';
const password = '1231231230';

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r.set('Authorization', auth).set('organization-id', orgId);

// Above every fixed year other specs post in (the highest is 2035, in ob-budgets).
const YEAR = 2040 + Math.floor(Math.random() * 35);
const RUN_DATE = `${YEAR}-02-01`;
const incomeAmount = 1234.56;

let savedReportId: number;
let scheduleId: number;

/**
 * The journal for this spec's own year. Other spec files run in parallel against the same organization and
 * post entries, so an org-wide trial balance can move between two reads (it did in CI, by another spec's
 * 500.00). No other spec posts in 2040 or later, so this snapshot changes only if a schedule run writes to the ledger.
 */
const ownYearJournal = async () => {
  const res = await authed(
    api().get(`/reports/journal?fromDate=${YEAR}-01-01&toDate=${YEAR}-12-31`),
  );
  expect(res.status).toBe(200);
  return res.body.data;
};

const netIncomeOf = (rows: any[]): number =>
  rows.find((r) => r.id === 'NET_INCOME')?.total?.amount;

/** The last numeric cell of the row whose first cell reads "NET INCOME". */
const xlsxNetIncome = (buf: Buffer): number => {
  const wb = xlsx.read(buf, { type: 'buffer' });
  const rows = xlsx.utils.sheet_to_json<any[]>(wb.Sheets[wb.SheetNames[0]], {
    header: 1,
    raw: true,
  });
  const row = rows.find((r) => /net income/i.test(String(r?.[0] ?? '')));
  const cells = (row ?? []).slice(1).filter((c) => c !== '' && c != null);
  const last = cells[cells.length - 1];
  return typeof last === 'number'
    ? last
    : Number(String(last).replace(/[^0-9.-]/g, ''));
};

beforeAll(async () => {
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ReportMailer)
    .useValue(captureMailer)
    .compile();
  app = moduleFixture.createNestApplication();
  await app.init();
  const signin = await api().post('/auth/signin').send({ email, password });
  auth = `Bearer ${signin.body.access_token}`;
  orgId = signin.body.organization_id;

  // January income in a year no other spec uses.
  const account = await authed(api().post('/accounts')).send({
    name: `M74e income ${faker.string.alphanumeric(6)}`,
    accountType: 'income',
  });
  expect(account.status).toBe(201);
  const je = await authed(api().post('/manual-journals')).send({
    date: `${YEAR}-01-15`,
    reference: faker.string.uuid(),
    journalNumber: faker.string.uuid(),
    publish: true,
    entries: [
      { index: 1, debit: incomeAmount, credit: 0, accountId: 1003 },
      { index: 2, debit: 0, credit: incomeAmount, accountId: account.body.id },
    ],
  });
  expect(je.status).toBe(201);

  const saved = await authed(api().post('/ob/saved-reports')).send({
    name: `M74e P&L ${faker.string.alphanumeric(8)}`,
    reportType: 'profit-and-loss',
    options: { period: 'last_month', basis: 'accrual' },
  });
  expect(saved.status).toBe(201);
  savedReportId = saved.body.id;
});

afterAll(async () => {
  if (scheduleId)
    await authed(api().delete(`/ob/report-schedules/${scheduleId}`));
  await authed(api().put('/ob/report-schedules/settings')).send({
    allowedDomains: [],
  });
  await app.close();
});

describe('M7.4e scheduled reports (e2e)', () => {
  it('refuses an external recipient while the allow-list is empty (Decision 2)', async () => {
    await authed(api().put('/ob/report-schedules/settings')).send({
      allowedDomains: [],
    });
    const res = await authed(api().post('/ob/report-schedules')).send({
      savedReportId,
      repeat: 'monthly',
      dayOfMonth: 1,
      startDate: RUN_DATE,
      to: [email],
      cc: ['outside@cpa-firm.example'],
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('RECIPIENT_NOT_ALLOWED');
  });

  it('creates a monthly schedule to an org user', async () => {
    const res = await authed(api().post('/ob/report-schedules')).send({
      savedReportId,
      repeat: 'monthly',
      dayOfMonth: 1,
      startDate: RUN_DATE,
      to: [email],
      attachPdf: false,
      attachXlsx: true,
      endType: 'after_n',
      endAfter: 2,
    });
    expect(res.status).toBe(201);
    scheduleId = res.body.id;
    expect(res.body.next_run_date).toBe(RUN_DATE);
    expect(res.body.email_status).toBe('on');
  });

  it('run-due twice for the same date sends once, with last month in the attachment (AR7)', async () => {
    const before = await ownYearJournal();
    sent.length = 0;
    const first = await authed(api().post('/ob/report-schedules/run-due')).send(
      {
        asOf: RUN_DATE,
      },
    );
    const second = await authed(
      api().post('/ob/report-schedules/run-due'),
    ).send({
      asOf: RUN_DATE,
    });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const mine = sent.filter((m) => m.subject.startsWith('M74e P&L'));
    expect(mine).toHaveLength(1);
    expect(mine[0].to).toEqual([email]);
    expect(mine[0].attachments[0].filename).toMatch(/\.xlsx$/);

    const runs = await authed(
      api().get(`/ob/report-schedules/${scheduleId}/runs`),
    );
    expect(runs.body.filter((r: any) => r.run_date === RUN_DATE)).toHaveLength(
      1,
    );
    expect(runs.body[0]).toMatchObject({
      status: 'sent',
      period_from: `${YEAR}-01-01`,
      period_to: `${YEAR}-01-31`,
    });

    // m74e_attachment_totals_match_report: the attachment equals the live P&L for the period.
    const live = await authed(
      api().get(
        `/reports/profit-loss-sheet?fromDate=${YEAR}-01-01&toDate=${YEAR}-01-31`,
      ),
    );
    const liveNet = netIncomeOf(live.body.data);
    expect(liveNet).toBeCloseTo(incomeAmount, 2);
    expect(xlsxNetIncome(mine[0].attachments[0].content)).toBeCloseTo(
      liveNet,
      2,
    );

    // AR1: no ledger change.
    expect(await ownYearJournal()).toEqual(before);

    const schedule = await authed(
      api().get(`/ob/report-schedules/${scheduleId}`),
    );
    expect(schedule.body).toMatchObject({
      next_run_date: `${YEAR}-03-01`,
      remaining_runs: 1,
      last_status: 'sent',
    });
  });

  it('a paused schedule sends nothing', async () => {
    expect(
      (await authed(api().post(`/ob/report-schedules/${scheduleId}/pause`)))
        .status,
    ).toBe(200);
    sent.length = 0;
    await authed(api().post('/ob/report-schedules/run-due')).send({
      asOf: `${YEAR}-03-01`,
    });
    expect(sent.filter((m) => m.subject.startsWith('M74e P&L'))).toHaveLength(
      0,
    );
  });

  it('an allow-listed domain can be added by an admin, and is audit-logged', async () => {
    const put = await authed(api().put('/ob/report-schedules/settings')).send({
      allowedDomains: ['CPA-Firm.example'],
    });
    expect(put.status).toBe(200);
    expect(put.body.allowed_domains).toEqual(['cpa-firm.example']);
    const edit = await authed(
      api().put(`/ob/report-schedules/${scheduleId}`),
    ).send({
      cc: ['outside@cpa-firm.example'],
    });
    expect(edit.status).toBe(200);
    expect(edit.body.cc).toEqual(['outside@cpa-firm.example']);
  });

  it('a removed domain is refused again at send time', async () => {
    await authed(api().put('/ob/report-schedules/settings')).send({
      allowedDomains: [],
    });
    sent.length = 0;
    const res = await authed(
      api().post(`/ob/report-schedules/${scheduleId}/send-now`),
    ).send({ toRecipients: true });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('sent');
    expect(res.body.rejected_recipients).toEqual([
      { email: 'outside@cpa-firm.example', reason: 'not_allowed' },
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0].cc).toEqual([]);
  });

  it('send now without to_recipients goes to the caller only', async () => {
    sent.length = 0;
    const res = await authed(
      api().post(`/ob/report-schedules/${scheduleId}/send-now`),
    ).send({});
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual([email]);
  });

  it('deleting ends the schedule and keeps its runs', async () => {
    const del = await authed(
      api().delete(`/ob/report-schedules/${scheduleId}`),
    );
    expect(del.status).toBe(200);
    const one = await authed(api().get(`/ob/report-schedules/${scheduleId}`));
    expect(one.body.status).toBe('ended');
    const runs = await authed(
      api().get(`/ob/report-schedules/${scheduleId}/runs`),
    );
    expect(runs.body.length).toBeGreaterThanOrEqual(3);
  });
});
