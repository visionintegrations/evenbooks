import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { OpeningBalancesError, openingBalancesEngine as api } from './openingBalances';

const rawPreview = {
  conversion_date: '2025-12-31',
  source: 'qbo-csv',
  journal_id: null,
  tb_mode: false,
  lines: [
    { account_id: 12, account_name: 'Checking', debit: 10000, credit: 0 },
    { account_id: 3, account_name: 'Opening Balance Equity', debit: 0, credit: 10000 },
  ],
  total_debit: 10000,
  total_credit: 10000,
  opening_balance_equity: 10000,
  expected_opening_balance_equity_balance: 10000.5,
  skipped: [{ account_id: 7, account_name: 'Accounts Receivable', provided: 250, imported: 200.1 }],
  conflicts: { count: 2, earliest_date: '2025-11-03', types: ['Expense'] },
  errors: [{ code: 'AR_AP_MISMATCH', message: 'A/R differs', line: 1 }],
  warnings: ['careful'],
};

const input = {
  conversionDate: '2025-12-31',
  lines: [
    { accountId: '12', debit: 1_000_000, credit: 0 },
    { accountId: '7', debit: 25_000, credit: 0 },
  ],
};

describe('opening balances engine client', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('posts the dry-run body in snake_case decimals and maps the answer to cents', async () => {
    const calls = stubEngine(() => ({ body: rawPreview }));
    const p = await api.dryRun(input);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/ob/migration/opening-balances/dry-run',
      body: {
        conversion_date: '2025-12-31',
        lines: [
          { account_id: 12, debit: 10000, credit: 0 },
          { account_id: 7, debit: 250, credit: 0 },
        ],
      },
    });
    expect(calls[0]!.body).not.toHaveProperty('force');
    expect(p).toMatchObject({
      conversionDate: '2025-12-31',
      journalId: null,
      tbMode: false,
      totalDebit: 1_000_000,
      openingBalanceEquity: 1_000_000,
      expectedObeBalance: 1_000_050,
      lines: [
        { accountId: '12', accountName: 'Checking', debit: 1_000_000, credit: 0 },
        { accountId: '3', accountName: 'Opening Balance Equity', debit: 0, credit: 1_000_000 },
      ],
      skipped: [{ accountId: '7', accountName: 'Accounts Receivable', provided: 25_000, imported: 20_010 }],
      conflicts: { count: 2, earliestDate: '2025-11-03', types: ['Expense'] },
      errors: [{ code: 'AR_AP_MISMATCH', message: 'A/R differs', line: 1 }],
      warnings: ['careful'],
    });
  });

  it('sends force and the closing-date headers on a post retry', async () => {
    const seen: Headers[] = [];
    stubEngine((req) => {
      seen.push(req.headers);
      return {
        body: { ...rawPreview, journal_id: 55, posted: true, created: false, previous_journal_id: 55 },
      };
    });
    const r = await api.post({ ...input, force: true }, { acknowledge: true, password: 's3cret' });
    expect(r).toMatchObject({ journalId: '55', created: false, previousJournalId: '55' });
    expect(seen[0]!.get('x-closing-date-acknowledge')).toBe('true');
    expect(seen[0]!.get('x-closing-date-password')).toBe('s3cret');
    expect(seen[0]!.get('authorization')).toBe('Bearer tok');
  });

  it('posts to the post path without override headers by default', async () => {
    const seen: { path: string; headers: Headers; body: unknown }[] = [];
    stubEngine((req, body) => {
      seen.push({ path: new URL(req.url).pathname, headers: req.headers, body });
      return {
        body: { ...rawPreview, journal_id: 9, posted: true, created: true, previous_journal_id: null },
      };
    });
    await api.post({ ...input, force: true });
    expect(seen[0]!.path).toBe('/api/ob/migration/opening-balances');
    expect(seen[0]!.body).toMatchObject({ force: true });
    expect(seen[0]!.headers.has('x-closing-date-acknowledge')).toBe(false);
    expect(seen[0]!.headers.has('x-closing-date-password')).toBe(false);
  });

  it('throws OpeningBalancesError with the code and the preview carried by the engine error', async () => {
    stubEngine(() => ({
      status: 409,
      body: {
        errors: [
          {
            statusCode: 409,
            type: 'CONVERSION_DATE_AFTER_TRANSACTIONS',
            message: '2 transaction(s) are dated on or before 2025-12-31',
            payload: { ...rawPreview, conflicts: { count: 3, earliestDate: '2025-10-01', types: ['Bill'] } },
          },
        ],
      },
    }));
    const err = await api.post(input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpeningBalancesError);
    const e = err as OpeningBalancesError;
    expect(e.status).toBe(409);
    expect(e.code).toBe('CONVERSION_DATE_AFTER_TRANSACTIONS');
    expect(e.preview?.conflicts).toEqual({ count: 3, earliestDate: '2025-10-01', types: ['Bill'] });
  });

  it('keeps closing-date codes without a preview', async () => {
    stubEngine(() => ({
      status: 400,
      body: { errors: [{ statusCode: 400, type: 'CLOSING_DATE_WARNING', message: 'Confirm' }] },
    }));
    const e = (await api.post(input).catch((x: unknown) => x)) as OpeningBalancesError;
    expect(e.code).toBe('CLOSING_DATE_WARNING');
    expect(e.preview).toBeNull();
  });

  it('reads an existing journal as cents lines', async () => {
    stubEngine((req) => {
      const p = new URL(req.url).pathname;
      if (p === '/api/manual-journals/55')
        return {
          body: {
            id: 55,
            date: '2025-12-31T00:00:00.000Z',
            journal_number: 'OPENING-BALANCE',
            entries: [
              { index: 2, account_id: 3, debit: 0, credit: 120.5 },
              { index: 1, account_id: 12, debit: 120.5, credit: 0 },
            ],
          },
        };
      if (p === '/api/ob/dimensions/settings') return { status: 404, body: {} };
      return undefined;
    });
    expect(await api.journal('55')).toEqual({
      id: '55',
      date: '2025-12-31',
      lines: [
        { accountId: '12', debit: 12_050, credit: 0 },
        { accountId: '3', debit: 0, credit: 12_050 },
      ],
    });
  });
});
