import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';

const path = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;
const FY = {
  data: {
    start_month: 4,
    start_month_name: 'april',
    this_fiscal_year: { from: '2026-04-01', to: '2027-03-31' },
    last_fiscal_year: { from: '2025-04-01', to: '2026-03-31' },
  },
};

describe('engine fiscal year and closing date', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('reads the fiscal year from /api/ob/fiscal-year', async () => {
    const calls = stubEngine((req) => (path(req) === 'GET /api/ob/fiscal-year' ? { body: FY } : undefined));
    expect(await engineSource.fiscalYear()).toEqual({
      startMonth: 4,
      thisFiscalYear: { from: '2026-04-01', to: '2027-03-31' },
      lastFiscalYear: { from: '2025-04-01', to: '2026-03-31' },
      editable: true,
    });
    expect(calls[0]?.search).toMatch(/^\?date=\d{4}-\d{2}-\d{2}$/);
  });

  it('falls back to a read-only calendar year when the engine has no fiscal-year endpoint', async () => {
    stubEngine(() => undefined);
    const fy = await engineSource.fiscalYear();
    expect(fy.startMonth).toBe(1);
    expect(fy.editable).toBe(false);
    expect(fy.thisFiscalYear.from.slice(5)).toBe('01-01');
  });

  it('saves the start month as camelCase and re-reads', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'PUT /api/ob/fiscal-year'
        ? { body: FY }
        : path(req) === 'GET /api/ob/fiscal-year'
          ? { body: FY }
          : undefined,
    );
    await engineSource.saveFiscalYearStartMonth(4);
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/api/ob/fiscal-year', body: { startMonth: 4 } });
  });

  it('maps the closing date and only sends a password in password mode', async () => {
    const calls = stubEngine((req) => {
      if (path(req) === 'GET /api/closing-date')
        return { body: { data: { closing_date: null, mode: null, has_password: false } } };
      if (path(req) === 'PUT /api/closing-date')
        return { body: { data: { closing_date: '2025-12-31', mode: 'password', has_password: true } } };
      if (path(req) === 'DELETE /api/closing-date')
        return { body: { data: { closing_date: null, mode: null, has_password: false } } };
      return undefined;
    });
    expect(await engineSource.closingDate()).toEqual({ closingDate: null, mode: 'warn', hasPassword: false });
    expect(
      await engineSource.saveClosingDate({
        closingDate: '2025-12-31',
        mode: 'password',
        password: 'secret1',
      }),
    ).toEqual({ closingDate: '2025-12-31', mode: 'password', hasPassword: true });
    await engineSource.saveClosingDate({ closingDate: '2025-12-31', mode: 'warn', password: 'ignored' });
    await engineSource.clearClosingDate();
    expect(calls.map((c) => [c.method, c.body])).toEqual([
      ['GET', undefined],
      ['PUT', { closingDate: '2025-12-31', mode: 'password', password: 'secret1' }],
      ['PUT', { closingDate: '2025-12-31', mode: 'warn' }],
      ['DELETE', undefined],
    ]);
  });
});
