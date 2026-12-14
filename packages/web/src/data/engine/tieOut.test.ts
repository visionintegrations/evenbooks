import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { runFormFields, tieOutApi, TieOutError } from './tieOut';

const path = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

describe('tie-out engine client', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('builds snake_case multipart fields per report kind', () => {
    expect(
      runFormFields({
        report: 'balance-sheet',
        basis: 'accrual',
        asOf: '2025-12-31',
        fromDate: '2025-01-01',
      }),
    ).toEqual({ report: 'balance-sheet', basis: 'accrual', source: 'qbo-csv', as_of: '2025-12-31' });
    expect(
      runFormFields({
        report: 'profit-loss',
        basis: 'cash',
        asOf: '2025-12-31',
        fromDate: '2026-01-01',
        toDate: '2026-03-31',
        acceptDates: true,
      }),
    ).toEqual({
      report: 'profit-loss',
      basis: 'cash',
      source: 'qbo-csv',
      from_date: '2026-01-01',
      to_date: '2026-03-31',
      accept_dates: 'true',
    });
  });

  it('reads the conversion date and camelises a run', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/ob/tie-out/context'
        ? { body: { conversion_date: '2025-06-30' } }
        : path(req) === 'GET /api/ob/tie-out/runs/7'
          ? {
              body: {
                id: 7,
                report: 'trial-balance',
                unmatched_qbo: [{ qbo_key: 'x', qbo_label: 'X', match_rule: null }],
                counts: { unmatched_evenbooks: 2 },
              },
            }
          : undefined,
    );
    expect(await tieOutApi.context()).toEqual({ conversionDate: '2025-06-30' });
    const run = await tieOutApi.run(7);
    expect(run.unmatchedQbo[0]).toEqual({ qboKey: 'x', qboLabel: 'X', matchRule: null });
    expect(run.counts.unmatchedEvenbooks).toBe(2);
  });

  it('sends mappings as snake_case', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'PUT /api/ob/tie-out/runs/7/mappings' ? { body: { id: 7 } } : undefined,
    );
    await tieOutApi.saveMappings(
      7,
      [
        { qboKey: 'a', accountId: 3 },
        { qboKey: 'b', contactId: null },
      ],
      true,
    );
    expect(calls[0]?.body).toEqual({
      lines: [
        { qbo_key: 'a', account_id: 3 },
        { qbo_key: 'b', contact_id: null },
      ],
      save_as_external_id: true,
    });
  });

  it('keeps the error code and camelised payload', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/ob/tie-out/runs/7'
        ? {
            status: 400,
            body: {
              errors: [
                {
                  type: 'TIEOUT_DATES_MISMATCH',
                  message: 'dates differ',
                  payload: { file: { from_date: '2025-01-01', to_date: '2025-12-31' } },
                },
              ],
            },
          }
        : undefined,
    );
    const err = await tieOutApi.run(7).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TieOutError);
    expect((err as TieOutError).code).toBe('TIEOUT_DATES_MISMATCH');
    expect((err as TieOutError).payload).toEqual({ file: { fromDate: '2025-01-01', toDate: '2025-12-31' } });
  });
});
