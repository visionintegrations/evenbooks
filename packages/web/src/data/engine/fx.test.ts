import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import { accountBody } from './accounts';
import { engineSource } from './index';

const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

describe('multi-currency on the engine (M8-FX slice 2)', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the switch and turns it on', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/fx/settings'
        ? { body: { enabled: false, base_currency: 'USD', in_use: false } }
        : pathOf(req) === 'POST /api/ob/fx/settings/enable'
          ? { body: { enabled: true, base_currency: 'USD', in_use: false } }
          : undefined,
    );
    expect(await engineSource.fxSettings()).toEqual({
      enabled: false,
      baseCurrency: 'USD',
      inUse: false,
      feedConfigured: false,
    });
    expect(await engineSource.enableMultiCurrency()).toEqual({
      enabled: true,
      baseCurrency: 'USD',
      inUse: false,
      feedConfigured: false,
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/ob/fx/settings',
      'POST /api/ob/fx/settings/enable',
    ]);
  });

  it('answers null when the engine has no multi-currency module', async () => {
    stubEngine(() => undefined);
    expect(await engineSource.fxSettings()).toBeNull();
  });

  it('lists, adds and removes currencies', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/currencies')
        return {
          body: [
            {
              id: 1,
              currency_code: 'USD',
              currency_name: 'US Dollar',
              currency_sign: '$',
              is_base_currency: true,
            },
            {
              id: 2,
              currency_code: 'EUR',
              currency_name: 'Euro',
              currency_sign: '€',
              is_base_currency: false,
            },
          ],
        };
      if (p === 'POST /api/currencies' || p === 'DELETE /api/currencies/JPY') return { body: {} };
      return undefined;
    });
    expect(await engineSource.currencies()).toEqual([
      { code: 'USD', name: 'US Dollar', sign: '$', isHome: true },
      { code: 'EUR', name: 'Euro', sign: '€', isHome: false },
    ]);
    await engineSource.addCurrency({ code: 'jpy', name: 'Japanese Yen', sign: '¥' });
    await engineSource.removeCurrency('JPY');
    expect(calls[1]!.body).toEqual({ currencyCode: 'JPY', currencyName: 'Japanese Yen', currencySign: '¥' });
    expect(calls[2]!).toMatchObject({ method: 'DELETE', path: '/api/currencies/JPY' });
  });

  it('keeps rates as decimal strings both ways', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/fx/rates')
        return {
          body: {
            data: [
              { id: 4, currency_code: 'EUR', date: '2026-01-10', rate: '1.123456789', source: 'manual' },
            ],
          },
        };
      if (p === 'POST /api/ob/fx/rates')
        return { body: { id: 5, currency_code: 'EUR', date: '2026-02-01', rate: '1.1', source: 'manual' } };
      if (p === 'PUT /api/ob/fx/rates/5')
        return { body: { id: 5, currency_code: 'EUR', date: '2026-02-02', rate: '1.2', source: 'manual' } };
      if (p === 'DELETE /api/ob/fx/rates/5') return { body: { id: 5 } };
      return undefined;
    });
    expect(await engineSource.exchangeRates()).toEqual([
      { id: '4', currencyCode: 'EUR', date: '2026-01-10', rate: '1.123456789', source: 'manual' },
    ]);
    const created = await engineSource.saveExchangeRate(null, {
      currencyCode: 'eur',
      date: '2026-02-01',
      rate: '1.1',
    });
    expect(created.rate).toBe('1.1');
    await engineSource.saveExchangeRate('5', { currencyCode: 'EUR', date: '2026-02-02', rate: '1.2' });
    await engineSource.deleteExchangeRate('5');
    expect(calls[1]!.body).toEqual({ currencyCode: 'EUR', date: '2026-02-01', rate: '1.1' });
    expect(typeof (calls[1]!.body as { rate: unknown }).rate).toBe('string');
    expect(calls[2]!.body).toEqual({ date: '2026-02-02', rate: '1.2' });
    expect(calls[3]!).toMatchObject({ method: 'DELETE', path: '/api/ob/fx/rates/5' });
  });

  it('turns engine refusals into readable errors', async () => {
    stubEngine(() => ({
      status: 400,
      body: { errors: [{ type: 'EXCHANGE_RATE_IN_USE', message: 'in use', payload: { usedBy: 'bills' } }] },
    }));
    const err = await engineSource.deleteExchangeRate('9').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).codes).toContain('EXCHANGE_RATE_IN_USE');
    expect((err as ApiError).message).toMatch(/can’t be deleted/);
  });

  it('sends an account currency on create only', () => {
    const input = {
      name: 'Euro checking',
      code: '',
      accountType: 'bank',
      detailType: null,
      parentId: null,
      description: '',
      currency: 'EUR',
    };
    expect(accountBody(input, { detailTypes: false }).currencyCode).toBe('EUR');
    expect(accountBody(input, { detailTypes: false, editing: true })).not.toHaveProperty('currencyCode');
    expect(accountBody({ ...input, currency: null }, { detailTypes: false })).not.toHaveProperty(
      'currencyCode',
    );
  });
});

describe('multi-currency on the engine (M8-FX slice 3)', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads feed_configured and asks the feed for 1 EUR in USD as a decimal string', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/fx/settings'
        ? { body: { enabled: true, base_currency: 'USD', in_use: true, feed_configured: true } }
        : pathOf(req) === 'GET /api/exchange-rates/latest'
          ? { body: { base_currency: 'EUR', to_currency: 'USD', exchange_rate: 1.0825 } }
          : undefined,
    );
    expect((await engineSource.fxSettings())?.feedConfigured).toBe(true);
    expect(await engineSource.latestFeedRate('eur', 'USD')).toBe('1.0825');
    expect(calls[1]!.search).toBe('?from_currency=EUR&to_currency=USD');
  });

  it('refuses a feed answer that is not a usable rate', async () => {
    stubEngine((req) =>
      pathOf(req) === 'GET /api/exchange-rates/latest' ? { body: { exchange_rate: 0 } } : undefined,
    );
    await expect(engineSource.latestFeedRate('EUR', 'USD')).rejects.toBeInstanceOf(ApiError);
  });

  it('shows stored rates canonically ("1.100000000" from DECIMAL(19,9) → "1.1")', async () => {
    stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/fx/rates'
        ? {
            body: {
              data: [
                { id: 1, currency_code: 'EUR', date: '2026-01-10', rate: '1.100000000', source: 'manual' },
                { id: 2, currency_code: 'GBP', date: '2026-01-10', rate: '2.000000000', source: 'feed' },
              ],
            },
          }
        : undefined,
    );
    expect((await engineSource.exchangeRates()).map((r) => r.rate)).toEqual(['1.1', '2']);
  });

  it('gives a customer or vendor with no currency the home currency, not USD', async () => {
    stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/organization/current') return { body: { metadata: { base_currency: 'GBP' } } };
      if (p === 'GET /api/customers') {
        return {
          body: {
            data: [{ id: 1, display_name: 'Ada', currency_code: null, active: true }],
            pagination: { total: 1 },
          },
        };
      }
      if (p === 'GET /api/vendors') {
        return {
          body: {
            data: [{ id: 2, display_name: 'Bolt', currency_code: '', active: true }],
            pagination: { total: 1 },
          },
        };
      }
      if (p === 'GET /api/sale-invoices' || p === 'GET /api/payments-received') return { body: { data: [] } };
      return undefined;
    });
    const customers = await engineSource.customers();
    expect(customers.map((c) => c.currency)).toContain('GBP');
    expect(customers.map((c) => c.currency)).not.toContain('USD');
    expect((await engineSource.vendors()).map((v) => v.currency)).toEqual(['GBP']);
  });

  it('gives every vendor (active and inactive) and one vendor’s detail the home currency when it has none', async () => {
    stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/organization/current') return { body: { metadata: { base_currency: 'GBP' } } };
      if (p === 'GET /api/vendors') {
        const inactive = new URL(req.url).searchParams.has('inactive_mode');
        return {
          body: {
            data: inactive
              ? [{ id: 3, display_name: 'Cog', currency_code: 'EUR', active: false }]
              : [{ id: 2, display_name: 'Bolt', currency_code: null, active: true }],
          },
        };
      }
      if (p === 'GET /api/vendors/2') return { body: { id: 2, display_name: 'Bolt', currency_code: null } };
      return undefined;
    });
    expect((await engineSource.allVendors()).map((v) => [v.displayName, v.currency])).toEqual([
      ['Bolt', 'GBP'],
      ['Cog', 'EUR'],
    ]);
    expect((await engineSource.vendor('2')).currency).toBe('GBP');
  });

  it('reads a bill’s own currency for Pay bills (absent when the engine sends none)', async () => {
    stubEngine((req) =>
      pathOf(req) === 'GET /api/bills'
        ? {
            body: {
              data: [
                {
                  id: 1,
                  vendor_id: 2,
                  bill_date: '2026-11-01',
                  total: 500,
                  due_amount: 500,
                  is_open: true,
                  currency_code: 'eur',
                },
                {
                  id: 2,
                  vendor_id: 3,
                  bill_date: '2026-11-01',
                  total: 200,
                  due_amount: 200,
                  is_open: true,
                  currency_code: null,
                },
              ],
            },
          }
        : undefined,
    );
    const bills = await engineSource.openBills();
    expect(bills[0]!.currency).toBe('EUR');
    expect(bills[1]).not.toHaveProperty('currency');
  });
});
