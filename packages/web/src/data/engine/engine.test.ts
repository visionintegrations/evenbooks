import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { camelize } from '@/lib/api/normalize';
import { engineSource } from './index';
import { resetCapabilities } from './capabilities';
import { invoiceBody, mapInvoiceDetail } from './invoices';
import { ProfileSaveError } from './customers';
import type { CustomerInput } from '../types';

const customerInput: CustomerInput = {
  salutation: '',
  firstName: '',
  lastName: '',
  company: '',
  displayName: 'Harbor Kite Shop',
  email: '',
  phone: '',
  mobile: '',
  website: '',
  note: '',
  contactType: 'business',
  currency: 'USD',
  billing: {},
  shipping: {},
  openingBalance: null,
  openingBalanceAt: '',
  active: true,
  profile: {
    termId: '3',
    parentId: '4',
    billWithParent: true,
    taxExempt: false,
    taxExemptReason: null,
    taxExemptionDetails: null,
    creditLimit: 100_000,
  },
};

type Route = (req: Request, body: unknown) => { status?: number; body: unknown } | undefined;

/** Stub fetch with a router; records every request. */
function stubEngine(route: Route) {
  const calls: { method: string; path: string; search: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      const url = new URL(req.url);
      const text = req.method === 'GET' ? '' : await req.text();
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ method: req.method, path: url.pathname, search: url.search, body });
      const r = route(req, body) ?? {
        status: 404,
        body: { message: `Cannot ${req.method} ${url.pathname}` },
      };
      return new Response(JSON.stringify(r.body), {
        status: r.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return calls;
}

const path = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

describe('engine data source', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    resetCapabilities();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('lists customers from snake_case, merging inactive ones and overdue balances, with auth headers', async () => {
    const calls = stubEngine((req) => {
      const url = new URL(req.url);
      expect(req.headers.get('authorization')).toBe('Bearer tok');
      expect(req.headers.get('organization-id')).toBe('org1');
      if (url.pathname === '/api/customers')
        return {
          body: {
            data: url.searchParams.get('inactive_mode')
              ? [
                  {
                    id: 2,
                    display_name: 'Old Barn Events',
                    active: 0,
                    closing_balance: 0,
                    currency_code: 'USD',
                  },
                ]
              : [
                  {
                    id: 1,
                    display_name: 'Lakeside Tent Co',
                    company_name: 'Lakeside Tent Co LLC',
                    work_phone: '555-0100',
                    billing_address1: '1 Main St',
                    billing_address_city: 'Springfield',
                    billing_address_state: 'IL',
                    closing_balance: 1300.5,
                    active: 1,
                    currency_code: 'USD',
                    customer_type: 'business',
                  },
                ],
          },
        };
      if (url.pathname === '/api/sale-invoices')
        return { body: { data: [{ id: 9, customer_id: 1, is_overdue: true, due_amount: 200.25 }] } };
      if (url.pathname === '/api/payments-received') return { body: { data: [] } };
      return undefined;
    });
    const list = await engineSource.customers();
    expect(list.map((c) => [c.displayName, c.active, c.openBalance, c.overdueBalance])).toEqual([
      ['Lakeside Tent Co', true, 130_050, 20_025],
      ['Old Barn Events', false, 0, 0],
    ]);
    expect(list[0]!.billingAddress).toBe('1 Main St\nSpringfield, IL');
    expect(calls.find((c) => c.path === '/api/customers')?.search).toContain('page_size=1000');
  });

  it('falls back to built-in terms and no profile when A4 is not deployed (404)', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/customers/5'
        ? { body: { id: 5, display_name: 'Cove Diner', customer_type: 'individual', closing_balance: 0 } }
        : undefined,
    );
    expect((await engineSource.paymentTerms()).map((t) => t.name)).toEqual([
      'Due on receipt',
      'Net 15',
      'Net 30',
      'Net 60',
    ]);
    expect((await engineSource.capabilities()).customerProfiles).toBe(false);
    const c = await engineSource.customer('5');
    expect(c.profile).toBeNull();
    expect(c.profileStatus).toBe('not-installed');
    expect(c.contactType).toBe('individual');
  });

  it('treats a server error on the terms probe as no A4 (tenant not migrated) and retries next time', async () => {
    let probes = 0;
    stubEngine((req) => {
      if (path(req) === 'GET /api/ob/payment-terms') {
        probes += 1;
        return { status: 500, body: { statusCode: 500, message: 'Internal server error' } };
      }
      return undefined;
    });
    expect(await engineSource.capabilities()).toEqual({
      customerProfiles: false,
      customerProfilesUnavailable: true,
    });
    expect((await engineSource.paymentTerms())[0]?.builtin).toBe(true);
    expect(probes).toBe(2);
  });

  it('writes the profile whenever the form showed it, without re-probing; skips it otherwise', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (p === 'GET /api/ob/payment-terms') return { status: 503, body: {} };
      if (p === 'PUT /api/customers/12') return { body: { id: 12 } };
      if (p === 'PUT /api/ob/customers/12/profile') return { body: {} };
      return undefined;
    });
    await engineSource.saveCustomer('12', customerInput, { saveProfile: true });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'PUT /api/customers/12',
      'PUT /api/ob/customers/12/profile',
    ]);
    calls.length = 0;
    await engineSource.saveCustomer('12', customerInput, { saveProfile: false });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['PUT /api/customers/12']);
  });

  it('a failed profile write (even a network error) surfaces as ProfileSaveError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        if (new URL(req.url).pathname.includes('/profile')) throw new TypeError('Failed to fetch');
        return new Response(JSON.stringify({ id: 12 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const err = await engineSource
      .saveCustomer('12', customerInput, { saveProfile: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProfileSaveError);
  });

  it('marks the profile unavailable (not absent) when A4 answers with a server error', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === 'GET /api/customers/5') return { body: { id: 5, display_name: 'Cove Diner' } };
      if (p === 'GET /api/ob/payment-terms') return { body: [] };
      if (p === 'GET /api/ob/customers/5/profile') return { status: 500, body: {} };
      return undefined;
    });
    const c = await engineSource.customer('5');
    expect(c.profileStatus).toBe('unavailable');
    expect(c.profile).toBeNull();
  });

  it('saves a customer then its A4 profile; a profile error keeps the new id', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (p === 'GET /api/ob/payment-terms')
        return { body: [{ id: 3, name: 'Net 30', type: 'days', due_days: 30, active: 1, is_default: 0 }] };
      if (p === 'POST /api/customers') return { status: 201, body: { id: 12 } };
      if (p === 'PUT /api/ob/customers/12/profile')
        return { status: 400, body: { errors: [{ type: 'PARENT_CUSTOMER_CYCLE' }] } };
      return undefined;
    });
    const err = await engineSource
      .saveCustomer(null, customerInput, { saveProfile: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProfileSaveError);
    expect((err as ProfileSaveError).customerId).toBe('12');
    expect((err as ProfileSaveError).fieldErrors.parentId).toMatch(/sub-customers/);
    expect(calls.find((c) => c.path === '/api/customers')?.body).toMatchObject({
      displayName: 'Harbor Kite Shop',
      customerType: 'business',
      currencyCode: 'USD',
      email: null,
    });
    expect(calls.find((c) => c.path === '/api/ob/customers/12/profile')?.body).toEqual({
      paymentTermId: 3,
      parentCustomerId: 4,
      billWithParent: true,
      taxExempt: false,
      taxExemptReason: null,
      taxExemptionDetails: null,
      creditLimit: 1000,
    });
  });

  it('posts a delivered invoice with entries, term and discount; surfaces the duplicate-number error', async () => {
    stubEngine((req) =>
      path(req) === 'POST /api/sale-invoices'
        ? { status: 400, body: { errors: [{ type: 'INVOICE_NUMBER_NOT_UNIQUE' }] } }
        : undefined,
    );
    const input = {
      customerId: '1',
      invoiceDate: '2026-12-01',
      dueDate: '2026-12-31',
      invoiceNo: ' 1001 ',
      termId: '3',
      poNumber: 'PO-7',
      message: 'Thanks',
      discount: { kind: 'percent' as const, value: 10 },
      lines: [{ productId: '1000', description: 'Tent', qty: 2, rate: 850, taxRateId: '4' }],
    };
    expect(invoiceBody(input)).toEqual({
      customerId: 1,
      invoiceDate: '2026-12-01',
      dueDate: '2026-12-31',
      invoiceNo: '1001',
      paymentTermId: 3,
      referenceNo: 'PO-7',
      invoiceMessage: 'Thanks',
      delivered: true,
      discount: 10,
      discountType: 'percentage',
      entries: [{ index: 1, itemId: 1000, description: 'Tent', quantity: 2, rate: 850, taxRateId: 4 }],
    });
    expect(invoiceBody({ ...input, invoiceNo: '', termId: undefined, discount: null })).not.toHaveProperty(
      'invoiceNo',
    );
    const err = await engineSource.saveInvoice(null, input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).fieldErrors.invoiceNo).toBeDefined();
  });

  it('maps a saved invoice for editing', () => {
    const d = mapInvoiceDetail(
      camelize({
        id: 1,
        invoice_no: '1001',
        customer_id: 1,
        invoice_date: '2026-12-01',
        due_date: '2026-12-31',
        total: 1700,
        subtotal: 1700,
        due_amount: 1200,
        payment_amount: 500,
        is_delivered: true,
        reference_no: 'PO-7',
        discount: 5,
        discount_type: 'amount',
        payment_term_id: 3,
        entries: [{ index: 1, item_id: 1000, quantity: 2, rate: 850, amount: 1700, tax_rate_id: null }],
      }),
    );
    expect(d).toMatchObject({
      invoiceNo: '1001',
      customerId: '1',
      total: 170_000,
      balance: 120_000,
      paid: 50_000,
      termId: '3',
      poNumber: 'PO-7',
      discount: { kind: 'value', value: 5 },
      lines: [{ productId: '1000', qty: 2, rate: 850, amount: 170_000, taxRateId: null }],
    });
  });

  it('posts a payment with the amount received and only the non-zero applications', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'POST /api/payments-received'
        ? { status: 201, body: { id: 4, payment_receive_no: 'PAY-00004' } }
        : undefined,
    );
    const r = await engineSource.savePayment({
      customerId: '1',
      paymentDate: '2026-12-10',
      amount: 30_000,
      referenceNo: 'CHK 42',
      depositAccountId: '1002',
      memo: '',
      entries: [
        { invoiceId: '1', amount: 5_000 },
        { invoiceId: '2', amount: 0 },
      ],
    });
    expect(r).toEqual({ id: '4', paymentNo: 'PAY-00004' });
    expect(calls[0]!.body).toEqual({
      customerId: 1,
      paymentDate: '2026-12-10',
      amount: 300,
      referenceNo: 'CHK 42',
      depositAccountId: 1002,
      entries: [{ invoiceId: 1, paymentAmount: 50 }],
    });
  });
});
