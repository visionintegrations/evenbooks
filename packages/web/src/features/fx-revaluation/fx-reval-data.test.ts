import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import { createRevaluation, fetchRevaluations, fetchUnrealized, voidRevaluation } from './fx-reval-data';

const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;
const run = (status: 'posted' | 'voided') => ({
  id: 4,
  date: '2026-11-30',
  reversal_date: '2026-12-01',
  status,
  gain_loss: '15.500',
  rates: [{ currency_code: 'EUR', rate: '1.250000000' }],
  lines: [],
  voided_at: status === 'voided' ? '2026-12-02T09:00:00Z' : null,
});

describe('revaluation calls on the engine (M8-FX slice 4)', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts { date, rates: { EUR: "1.25" } } and reads the run’s rate list back', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/fx/revaluations' ? { body: run('posted') } : undefined,
    );
    const saved = await createRevaluation('2026-11-30', [{ currency: 'EUR', rate: '1.25' }]);
    expect(calls[0]!.body).toEqual({ date: '2026-11-30', rates: { EUR: '1.25' } });
    expect(saved).toMatchObject({ id: '4', gainLoss: 1550, rates: [{ currency: 'EUR', rate: '1.25' }] });
  });

  it('voids by id and lists the history', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/fx/revaluations/4/void'
        ? { body: run('voided') }
        : pathOf(req) === 'GET /api/ob/fx/revaluations'
          ? { body: { revaluations: [run('voided')] } }
          : undefined,
    );
    expect((await voidRevaluation('4')).status).toBe('voided');
    expect((await fetchRevaluations()).map((r) => r.status)).toEqual(['voided']);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/ob/fx/revaluations/4/void',
      'GET /api/ob/fx/revaluations',
    ]);
  });

  it('asks the unrealized report for the as-of date, and surfaces engine errors in our words', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/fx/reports/unrealized-gain-loss'
        ? {
            body: {
              as_of_date: '2026-11-30',
              currency_code: 'USD',
              rates: [],
              items: [],
              total: '0',
              posted: null,
            },
          }
        : pathOf(req) === 'POST /api/ob/fx/revaluations'
          ? {
              status: 400,
              body: { errors: [{ status_code: 400, type: 'FX_REVALUATION_NOTHING_TO_POST', message: 'x' }] },
            }
          : undefined,
    );
    expect((await fetchUnrealized('2026-11-30')).items).toEqual([]);
    expect(new URLSearchParams(calls[0]!.search).get('as_of_date')).toBe('2026-11-30');
    const err = await createRevaluation('2026-11-30', []).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe(
      'Nothing changes at these rates on this date, so there is nothing to post.',
    );
  });
});
