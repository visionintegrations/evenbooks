import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';
import { abilitiesFrom, resetSalesTaxAbilities } from './sales-tax';

const path = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

const PERIODS = {
  agency_id: 3,
  agency_name: 'State Revenue Office',
  filing_frequency: 'quarterly',
  basis: 'accrual',
  truncated: false,
  periods: [
    {
      period_start: '2026-07-01',
      period_end: '2026-09-30',
      status: 'filed',
      filed_at: '2026-10-05T10:00:00.000Z',
      collected: 812.345,
      adjusted: -2.1,
      paid: 810.25,
      owed: 0,
      filed_amounts: { collected: 812.345, adjusted: -2.1, paid: 0, owed: 810.25 },
    },
    {
      period_start: '2026-10-01',
      period_end: '2026-12-31',
      status: 'open',
      filed_at: null,
      collected: '0.29',
      adjusted: 0,
      paid: 0,
      owed: '0.29',
      filed_amounts: null,
    },
  ],
};

describe('engine sales tax', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    resetSalesTaxAbilities();
    setSession(null);
  });

  it('maps agencies from snake_case', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/ob/sales-tax/agencies'
        ? {
            body: {
              agencies: [
                {
                  id: 3,
                  name: 'State Revenue Office',
                  filing_frequency: 'quarterly',
                  start_date: '2026-01-01T00:00:00.000Z',
                  reporting_method: 'cash',
                  registration_number: null,
                  liability_account_id: 40,
                  active: 1,
                  rate_ids: [5, 6],
                },
              ],
            },
          }
        : undefined,
    );
    expect(await engineSource.taxAgencies()).toEqual([
      {
        id: '3',
        name: 'State Revenue Office',
        filingFrequency: 'quarterly',
        startDate: '2026-01-01',
        reportingMethod: 'cash',
        registrationNumber: '',
        active: true,
        rateIds: ['5', '6'],
      },
    ]);
  });

  it('maps filing periods to cents (no float drift) with the filed snapshot', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/ob/sales-tax/agencies/3/periods' ? { body: PERIODS } : undefined,
    );
    const r = await engineSource.taxPeriods('3');
    expect(r.agencyId).toBe('3');
    expect(r.periods[0]).toEqual({
      periodStart: '2026-07-01',
      periodEnd: '2026-09-30',
      filed: true,
      filedAt: '2026-10-05T10:00:00.000Z',
      collected: 81235,
      adjusted: -210,
      paid: 81025,
      owed: 0,
      filedAmounts: { collected: 81235, adjusted: -210, paid: 0, owed: 81025 },
    });
    expect(r.periods[1]).toMatchObject({ filed: false, collected: 29, owed: 29, filedAmounts: null });
  });

  it('sends agency, payment and adjustment bodies in camelCase with decimal amounts', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (p === 'POST /api/ob/sales-tax/agencies') return { body: { id: 9 } };
      if (p === 'PUT /api/ob/sales-tax/agencies/9') return { body: { id: 9 } };
      if (p === 'POST /api/ob/sales-tax/payments') return { body: { id: 11 } };
      if (p === 'POST /api/ob/sales-tax/adjustments') return { body: { id: 12 } };
      if (p === 'POST /api/ob/sales-tax/agencies/9/periods/file') return { body: {} };
      if (p === 'POST /api/ob/sales-tax/payments/11/void') return { body: {} };
      return undefined;
    });
    const agency = {
      name: 'City Tax Office',
      filingFrequency: 'monthly' as const,
      startDate: '2026-01-01',
      reportingMethod: 'accrual' as const,
      registrationNumber: '',
    };
    await engineSource.saveTaxAgency(null, agency);
    await engineSource.saveTaxAgency('9', { ...agency, active: false });
    await engineSource.recordTaxPayment({
      agencyId: '9',
      periodStart: '2026-10-01',
      paymentDate: '2026-12-13',
      amount: 81025,
      bankAccountId: '7',
      referenceNo: '',
      memo: 'Q3',
      fileReturn: true,
    });
    await engineSource.recordTaxAdjustment({
      agencyId: '9',
      periodStart: '2026-10-01',
      adjustmentDate: '2026-12-13',
      amount: -1999,
      accountId: '20',
      reason: 'credit',
      memo: '',
    });
    await engineSource.fileTaxReturn('9', '2026-10-01');
    await engineSource.voidTaxPayment('11', 'Entered twice');
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/ob/sales-tax/agencies', agency],
      ['PUT', '/api/ob/sales-tax/agencies/9', { ...agency, active: false }],
      [
        'POST',
        '/api/ob/sales-tax/payments',
        {
          agencyId: 9,
          periodStart: '2026-10-01',
          paymentDate: '2026-12-13',
          amount: 810.25,
          bankAccountId: 7,
          memo: 'Q3',
          fileReturn: true,
        },
      ],
      [
        'POST',
        '/api/ob/sales-tax/adjustments',
        {
          agencyId: 9,
          periodStart: '2026-10-01',
          adjustmentDate: '2026-12-13',
          amount: -19.99,
          accountId: 20,
          reason: 'credit',
        },
      ],
      ['POST', '/api/ob/sales-tax/agencies/9/periods/file', { periodStart: '2026-10-01' }],
      ['POST', '/api/ob/sales-tax/payments/11/void', { reason: 'Entered twice' }],
    ]);
  });

  it('maps rates, combined components and agency assignment', async () => {
    const calls = stubEngine((req) => {
      if (path(req) === 'GET /api/ob/sales-tax/rates')
        return {
          body: {
            rates: [
              {
                tax_rate_id: 5,
                name: 'State',
                code: 'ST',
                rate: '6.25',
                active: true,
                is_combined: false,
                agency_id: 3,
                agency_name: 'State Revenue Office',
                components: [],
              },
              {
                tax_rate_id: 8,
                name: 'State + City',
                code: 'SC',
                rate: 8.25,
                active: true,
                is_combined: true,
                agency_id: null,
                agency_name: null,
                components: [{ tax_rate_id: 5, name: 'State', rate: 6.25, agency_id: 3, agency_name: 'S' }],
              },
            ],
          },
        };
      if (path(req) === 'PUT /api/ob/sales-tax/rates/5/agency') return { body: {} };
      if (path(req) === 'POST /api/ob/sales-tax/combined-rates') return { body: {} };
      return undefined;
    });
    const rates = await engineSource.salesTaxRates();
    expect(rates[0]).toMatchObject({ id: '5', rate: 6.25, isCombined: false, agencyId: '3' });
    expect(rates[1]).toMatchObject({ id: '8', isCombined: true, agencyId: null });
    expect(rates[1]!.components[0]).toEqual({
      id: '5',
      name: 'State',
      rate: 6.25,
      agencyId: '3',
      agencyName: 'S',
    });
    await engineSource.assignRateAgency('5', null);
    await engineSource.saveCombinedRate(null, {
      name: 'State + City',
      code: 'SC',
      description: '',
      componentIds: ['5', '6'],
    });
    expect(calls.slice(1).map((c) => c.body)).toEqual([
      { agencyId: null },
      { name: 'State + City', code: 'SC', componentIds: [5, 6] },
    ]);
  });

  it('maps the liability report and its query', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'GET /api/ob/sales-tax/liability'
        ? {
            body: {
              from_date: '2026-10-01',
              to_date: '2026-12-31',
              basis: 'accrual',
              agency_id: null,
              agencies: [
                {
                  agency_id: 3,
                  agency_name: 'State Revenue Office',
                  collected: 100.5,
                  adjusted: 0,
                  paid: 50,
                  owed: 50.5,
                  rates: [{ tax_rate_id: 5, name: 'State', rate: 6.25, collected: 100.5 }],
                },
              ],
              unassigned: { collected: 1, other: 0, owed: 1, rates: [] },
              totals: { collected: 101.5, adjusted: 0, paid: 50, owed: 51.5 },
              purchase_tax: -3.2,
              ledger_balance: 48.3,
            },
          }
        : undefined,
    );
    const r = await engineSource.salesTaxLiability({ fromDate: '2026-10-01', toDate: '2026-12-31' });
    expect(calls[0]!.search).toBe('?from_date=2026-10-01&to_date=2026-12-31');
    expect(r.agencies[0]).toMatchObject({ agencyId: '3', collected: 10050, owed: 5050 });
    expect(r.agencies[0]!.rates[0]).toEqual({ taxRateId: '5', name: 'State', rate: 6.25, collected: 10050 });
    expect(r.totals.owed).toBe(5150);
    expect(r.purchaseTax).toBe(-320);
    expect(r.ledgerBalance).toBe(4830);
  });

  it('maps payments and adjustments with void state', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/ob/sales-tax/payments'
        ? {
            body: {
              payments: [
                {
                  id: 11,
                  type: 'adjustment',
                  agency_id: 3,
                  period_start: '2026-10-01',
                  period_end: '2026-12-31',
                  date: '2026-12-13',
                  amount: '-19.99',
                  bank_account_id: null,
                  account_id: 20,
                  reason: 'credit',
                  reference_no: null,
                  memo: null,
                  voided_at: '2026-12-14 10:00:00',
                  void_reason: 'Wrong period',
                },
              ],
            },
          }
        : undefined,
    );
    expect(await engineSource.taxPayments()).toEqual([
      {
        id: '11',
        type: 'adjustment',
        agencyId: '3',
        periodStart: '2026-10-01',
        periodEnd: '2026-12-31',
        date: '2026-12-13',
        amount: -1999,
        bankAccountId: null,
        accountId: '20',
        reason: 'credit',
        referenceNo: '',
        memo: '',
        voided: true,
        voidReason: 'Wrong period',
      },
    ]);
  });

  it('reads abilities from the boot endpoint; an admin can do everything', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/dashboard/boot'
        ? { body: { abilities: [{ subject: 'all', action: 'manage' }], features: [] } }
        : undefined,
    );
    expect(await engineSource.salesTaxAbilities()).toEqual({
      manage: true,
      file: true,
      pay: true,
      adjust: true,
      voidPayment: true,
      voidAdjustment: true,
    });
  });

  it('falls back to allowing everything when abilities cannot be read (the engine still checks)', async () => {
    stubEngine(() => ({ status: 500, body: {} }));
    expect((await engineSource.salesTaxAbilities()).file).toBe(true);
  });

  it('turns an engine 403 into an ApiError', async () => {
    stubEngine(() => ({ status: 403, body: { statusCode: 403, message: 'You do not have permission' } }));
    await expect(engineSource.fileTaxReturn('3', '2026-10-01')).rejects.toBeInstanceOf(ApiError);
  });
});

describe('ability mapping', () => {
  const ab = (...pairs: [string, string][]) => pairs.map(([subject, action]) => ({ subject, action }));

  it('needs both permissions the engine checks for each action', () => {
    expect(abilitiesFrom(ab(['TaxRate', 'View']))).toEqual({
      manage: false,
      file: false,
      pay: false,
      adjust: false,
      voidPayment: false,
      voidAdjustment: false,
    });
    const r = abilitiesFrom(
      ab(
        ['TaxRate', 'View'],
        ['TaxRate', 'Create'],
        ['TaxRate', 'Edit'],
        ['TaxRate', 'Delete'],
        ['Cashflow', 'Create'],
        ['ManualJournal', 'Delete'],
      ),
    );
    expect(r).toEqual({
      manage: true,
      file: true,
      pay: true,
      adjust: false,
      voidPayment: false,
      voidAdjustment: true,
    });
  });
});
