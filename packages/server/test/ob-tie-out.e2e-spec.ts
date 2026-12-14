import request = require('supertest');
import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  ComputeItemCostQueue,
  WriteInventoryTransactionsGLEntriesQueue,
} from '@/modules/InventoryCost/types/InventoryCost.types';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

// Evenbooks M3: tie-out report against QuickBooks Online report exports.
// The test builds a trial-balance export from the engine's own report, so it ties on any company.
//
// Specs run one at a time, but earlier specs leave delayed background work behind: an inventory change
// queues a cost recompute that runs 10 s later and rewrites Inventory Asset / COGS rows. If one lands
// between reading the report and running the tie-out, the two see different books. So every test first
// waits until the inventory ledger queues are empty. (A fresh company per spec would be cleaner, but
// building an organization inside Jest fails: tenant migrations load only .js files. See KNOWN_ISSUES.)

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const LEDGER_QUEUES = [
  ComputeItemCostQueue,
  WriteInventoryTransactionsGLEntriesQueue,
];

/** Waits until no queued, delayed or running job can still write ledger rows. */
const waitForLedgerQueues = async () => {
  const queues = LEDGER_QUEUES.map((name) =>
    app.get<Queue>(getQueueToken(name), { strict: false }),
  );
  let last = '';
  for (let i = 0; i < 120; i++) {
    const counts = await Promise.all(
      queues.map((q) =>
        q.getJobCounts('active', 'delayed', 'waiting', 'prioritized', 'paused'),
      ),
    );
    const pending = counts.reduce(
      (s, c) => s + Object.values(c).reduce((a, b) => a + b, 0),
      0,
    );
    if (pending === 0) return;
    last = JSON.stringify(counts);
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error(`ledger queues did not drain: ${last}`);
};

const AS_OF = '2030-12-31';

/** Non-negative integer cents -> "1234.56" (no float arithmetic). */
const centsText = (cents: number) =>
  `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

/** Engine amount -> exact thousandths (the column is decimal(13,3)). */
const toMilli = (v: unknown) => Math.round(Number(v ?? 0) * 1000);
/** Thousandths -> cents, half to even, as the tie-out compares them (a half-cent balance is possible). */
const milliToCents = (milli: number) => {
  const abs = Math.abs(milli);
  let cents = Math.floor(abs / 10);
  const rest = abs % 10;
  if (rest > 5 || (rest === 5 && cents % 2 === 1)) cents += 1;
  return milli < 0 ? -cents : cents;
};

/** "Trial Balance" CSV with each account's own net balance, as the export lays it out. */
const trialBalanceCsv = async (tweak?: (rows: string[][]) => void) => {
  const res = await authed(
    api().get(
      `/reports/trial-balance-sheet?fromDate=2000-01-01&toDate=${AS_OF}`,
    ),
  );
  expect(res.status).toBe(200);
  const rows: string[][] = [];
  let debitCents = 0;
  let creditCents = 0;
  const walk = (nodes: any[], path: string[]) => {
    for (const n of nodes ?? []) {
      const children = n.children ?? [];
      const ownMilli =
        toMilli(n.balance) -
        children.reduce((s: number, c: any) => s + toMilli(c.balance), 0);
      const name = [...path, n.name].join(':');
      const cents = milliToCents(ownMilli);
      if (cents > 0) debitCents += cents;
      if (cents < 0) creditCents -= cents;
      rows.push([
        name,
        cents >= 0 ? centsText(cents) : '',
        cents < 0 ? centsText(-cents) : '',
      ]);
      walk(children, [...path, n.name]);
    }
  };
  walk(res.body.data.accounts, []);
  tweak?.(rows);
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return [
    'Sample Bakery Co.',
    'Trial Balance',
    'As of December 31, 2030',
    '',
    ',Debit,Credit',
    ...rows.map((r) => r.map(quote).join(',')),
    `TOTAL,${centsText(debitCents)},${centsText(creditCents)}`,
  ].join('\n');
};

const postRun = (body: Record<string, unknown>) =>
  authed(api().post('/ob/tie-out/runs')).send(body);

describe('Evenbooks M3 tie-out (e2e)', () => {
  let runId: number;

  beforeEach(waitForLedgerQueues, 90_000);

  it('ties a trial balance export built from the same books', async () => {
    const content = await trialBalanceCsv();
    const res = await postRun({
      report: 'trial-balance',
      as_of: AS_OF,
      content,
      file_name: 'tb.csv',
    });
    expect(res.status).toBe(201);
    expect(res.body.unmatched_evenbooks).toEqual([]);
    expect(res.body.lines.filter((l: any) => l.status === 'diff')).toEqual([]);
    expect(res.body.ties).toBe(true);
    runId = res.body.id;
  });

  it('accepts a multipart upload', async () => {
    const content = await trialBalanceCsv();
    const res = await authed(api().post('/ob/tie-out/runs'))
      .field('report', 'trial-balance')
      .field('as_of', AS_OF)
      .attach('file', Buffer.from(content), 'tb.csv');
    expect(res.status).toBe(201);
    expect(res.body.file_name).toBe('tb.csv');
  });

  it('reports a one-cent change as one difference', async () => {
    const content = await trialBalanceCsv((rows) => {
      rows.push(['Nowhere Account', '0.01', '']);
    });
    const res = await postRun({
      report: 'trial-balance',
      as_of: AS_OF,
      content,
    });
    expect(res.status).toBe(201);
    expect(res.body.ties).toBe(false);
    expect(res.body.unmatched_qbo.map((l: any) => l.qbo_label)).toEqual([
      'Nowhere Account',
    ]);
  });

  it('re-reads, lists and exports a saved run', async () => {
    const get = await authed(api().get(`/ob/tie-out/runs/${runId}`));
    expect(get.status).toBe(200);
    expect(get.body.at_run_time.ties).toBe(true);
    const list = await authed(
      api().get('/ob/tie-out/runs?report=trial-balance'),
    );
    expect(list.status).toBe(200);
    expect(list.body.runs[0].id).toBeGreaterThanOrEqual(runId);
    const csv = await authed(api().get(`/ob/tie-out/runs/${runId}/export.csv`));
    expect(csv.status).toBe(200);
    expect(csv.text.startsWith('Section,QuickBooks line')).toBe(true);
  });

  it('refuses wrong report types, multi-column files, differing dates and unknown lines', async () => {
    const tb = await trialBalanceCsv();
    let res = await postRun({
      report: 'balance-sheet',
      as_of: AS_OF,
      content: tb,
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('TIEOUT_REPORT_TYPE_MISMATCH');
    res = await postRun({
      report: 'profit-loss',
      content: 'Co\nProfit and Loss\nJanuary 2030\n\n,Jan,Feb\nRent,1.00,2.00',
    });
    expect(JSON.stringify(res.body)).toContain(
      'TIEOUT_MULTI_COLUMN_UNSUPPORTED',
    );
    res = await postRun({
      report: 'trial-balance',
      as_of: '2030-11-30',
      content: tb,
    });
    expect(JSON.stringify(res.body)).toContain('TIEOUT_DATES_MISMATCH');
    res = await authed(api().put(`/ob/tie-out/runs/${runId}/mappings`)).send({
      lines: [{ qbo_key: 'nope', account_id: 1 }],
    });
    expect(res.status).toBe(400);
  });

  it('deletes a run', async () => {
    const del = await authed(api().delete(`/ob/tie-out/runs/${runId}`));
    expect(del.status).toBe(200);
    const get = await authed(api().get(`/ob/tie-out/runs/${runId}`));
    expect(get.status).toBe(404);
  });
});
