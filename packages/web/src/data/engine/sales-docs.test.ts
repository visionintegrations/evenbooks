import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSession, setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { sds } from '../sales-docs';
import { publicRequest } from './http';
import { resetCapabilities } from './capabilities';
import { estimateBody, statementQuery } from './sales-docs';
import { invoiceBody } from './invoices';
import { engineSource } from './index';

const path = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

describe('sales docs engine source', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    resetCapabilities();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('detects modules by probing, a 404 meaning not installed', async () => {
    stubEngine((req) => {
      if (path(req) === 'GET /api/ob/estimates/statuses') return { body: { data: [] } };
      if (path(req) === 'GET /api/ob/delayed-transactions') return { status: 500, body: {} };
      return undefined; // statements: 404
    });
    expect(await sds().modules()).toEqual({ estimates: true, delayed: true, statements: false });
  });

  it('lists estimates with their B2 statuses in one extra call', async () => {
    const calls = stubEngine((req) => {
      if (path(req) === 'GET /api/sale-estimates')
        return {
          body: {
            data: [
              {
                id: 7,
                estimate_number: 'E-7',
                customer_id: 3,
                customer: { display_name: 'Pine Shop' },
                estimate_date: '2026-12-01',
                expiration_date: '2026-12-31',
                total: 1500.5,
              },
            ],
          },
        };
      if (path(req) === 'GET /api/ob/estimates/statuses')
        return { body: { data: [{ estimate_id: 7, status: 'accepted', is_partially_invoiced: true }] } };
      return undefined;
    });
    const rows = await sds().estimates();
    expect(rows).toEqual([
      {
        id: '7',
        estimateNo: 'E-7',
        customerId: '3',
        customerName: 'Pine Shop',
        estimateDate: '2026-12-01',
        expirationDate: '2026-12-31',
        total: 150_050,
        status: 'accepted',
        partiallyInvoiced: true,
      },
    ]);
    expect(calls[1]!.search).toBe('?ids=7');
  });

  it('builds the estimate body: message is note, the internal memo is never sent with it, delivered', () => {
    const body = estimateBody({
      customerId: '3',
      estimateDate: '2026-12-01',
      expirationDate: '2026-12-31',
      estimateNo: '',
      message: 'Thanks',
      memo: 'internal',
      discount: { kind: 'percent', value: 10 },
      lines: [{ productId: '9', description: 'Work', qty: 2, rate: 50, taxRateId: null }],
    });
    expect(body).toEqual({
      customerId: 3,
      estimateDate: '2026-12-01',
      expirationDate: '2026-12-31',
      note: 'Thanks',
      delivered: true,
      discount: 10,
      discountType: 'percentage',
      entries: [{ index: 1, itemId: 9, description: 'Work', quantity: 2, rate: 50 }],
    });
    // Engine text fields (note, terms) reach the PDF and the public page.
    expect(JSON.stringify(body)).not.toContain('internal');
  });

  it('stores the internal memo through the Evenbooks memo endpoint, not on the estimate', async () => {
    const calls = stubEngine((req) => {
      if (path(req) === 'POST /api/sale-estimates')
        return { status: 201, body: { id: 12, estimate_number: 'E-12' } };
      if (path(req) === 'PUT /api/ob/estimates/12/memo')
        return { body: { estimate_id: 12, memo: 'call first' } };
      return undefined;
    });
    const res = await sds().saveEstimate(null, {
      customerId: '3',
      estimateDate: '2026-12-01',
      expirationDate: '2026-12-31',
      estimateNo: '',
      message: 'Thanks',
      memo: 'call first',
      discount: null,
      lines: [{ productId: '9', description: 'Work', qty: 1, rate: 50, taxRateId: null }],
    });
    expect(res).toEqual({ id: '12', estimateNo: 'E-12' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/sale-estimates',
      'PUT /api/ob/estimates/12/memo',
    ]);
    expect(JSON.stringify(calls[0]!.body)).not.toContain('call first');
    expect(calls[1]!.body).toEqual({ memo: 'call first' });
  });

  it('reports a memo failure without rejecting, so the form never saves the estimate twice', async () => {
    const calls = stubEngine((req) => {
      if (path(req) === 'POST /api/sale-estimates')
        return { status: 201, body: { id: 12, estimate_number: 'E-12' } };
      if (path(req) === 'PUT /api/ob/estimates/12/memo')
        return { status: 500, body: { errors: [{ type: 'INTERNAL', message: 'Memo store down' }] } };
      return undefined;
    });
    const res = await sds().saveEstimate(null, {
      customerId: '3',
      estimateDate: '2026-12-01',
      expirationDate: '2026-12-31',
      estimateNo: '',
      message: '',
      memo: 'call first',
      discount: null,
      lines: [{ productId: '9', description: 'Work', qty: 1, rate: 50, taxRateId: null }],
    });
    expect(res).toMatchObject({ id: '12', estimateNo: 'E-12' });
    expect(res.memoError).toEqual(expect.any(String));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('reads the memo from the memo endpoint, ignoring engine terms and conditions', async () => {
    stubEngine((req) => {
      if (path(req) === 'GET /api/sale-estimates/12')
        return {
          body: {
            id: 12,
            estimate_number: 'E-12',
            customer_id: 3,
            estimate_date: '2026-12-01',
            expiration_date: '2026-12-31',
            note: 'Thanks',
            terms_conditions: 'legacy terms',
            entries: [],
          },
        };
      if (path(req) === 'GET /api/ob/estimates/12/memo')
        return { body: { estimate_id: 12, memo: 'call first' } };
      return undefined;
    });
    const detail = await sds().estimate('12');
    expect(detail.message).toBe('Thanks');
    expect(detail.memo).toBe('call first');
  });

  it('sends progress invoice amounts in currency units and returns the invoice id', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'POST /api/ob/estimates/7/progress-invoices'
        ? { status: 201, body: { invoice_id: 44, estimate_id: 7 } }
        : undefined,
    );
    const res = await sds().createProgressInvoice('7', {
      body: { mode: 'lines', lines: [{ estimateEntryIndex: 1, amount: 60_000 }] },
      invoiceDate: '2026-12-13',
      dueDate: '2026-12-13',
      invoiceNo: '',
    });
    expect(res).toEqual({ invoiceId: '44' });
    expect(calls[0]!.body).toEqual({
      mode: 'lines',
      lines: [{ estimateEntryIndex: 1, amount: 600 }],
      invoiceDate: '2026-12-13',
      dueDate: '2026-12-13',
    });
  });

  it('reads the current acceptance link without rotating it, and null when there is none', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'GET /api/ob/estimates/7/acceptance-link'
        ? { body: { data: { token: 't', url: 'http://x/estimate/t', expires_at: '2027-01-01T00:00:00Z' } } }
        : path(req) === 'GET /api/ob/estimates/8/acceptance-link'
          ? { body: { data: null } }
          : undefined,
    );
    expect(await sds().acceptanceLink('7')).toEqual({
      url: 'http://x/estimate/t',
      expiresAt: '2027-01-01T00:00:00Z',
    });
    expect(await sds().acceptanceLink('8')).toBeNull();
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('saves an invoice with picked delayed transactions through the B3 endpoint only', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'POST /api/ob/sale-invoices' || path(req) === 'POST /api/sale-invoices'
        ? { status: 201, body: { id: 5 } }
        : undefined,
    );
    const input = {
      customerId: '3',
      invoiceDate: '2026-12-13',
      dueDate: '2026-12-13',
      invoiceNo: '',
      poNumber: '',
      message: '',
      discount: null,
      lines: [],
    };
    await engineSource.saveInvoice(null, { ...input, delayedTransactionIds: ['11', '12'] });
    await engineSource.saveInvoice(null, input);
    expect(calls.map((c) => c.path)).toEqual(['/api/ob/sale-invoices', '/api/sale-invoices']);
    expect((calls[0]!.body as { delayedTransactionIds: number[] }).delayedTransactionIds).toEqual([11, 12]);
    expect(invoiceBody({ ...input, fromEstimateId: '7' }).fromEstimateId).toBe(7);
    expect('delayedTransactionIds' in invoiceBody(input)).toBe(false);
  });

  it('lists open delayed transactions for a customer and maps credits', async () => {
    const calls = stubEngine((req) =>
      path(req) === 'GET /api/ob/delayed-transactions'
        ? {
            body: {
              data: [
                {
                  id: 2,
                  type: 'credit',
                  customer_id: 3,
                  transaction_date: '2026-12-10',
                  transaction_no: 'DC-1',
                  total: 30,
                  status: 'open',
                  invoice_id: null,
                  lines: [{ index: 1, item_id: 9, description: null, quantity: 1, rate: 30, amount: 30 }],
                },
              ],
            },
          }
        : undefined,
    );
    const rows = await sds().delayedTxns({ customerId: '3', status: 'open' });
    expect(calls[0]!.search).toBe('?customerId=3&status=open&pageSize=200');
    expect(rows[0]).toMatchObject({ id: '2', type: 'credit', total: 3_000, number: 'DC-1', invoiceId: null });
  });

  it('statement queries drop the range for open item statements', () => {
    expect(
      statementQuery({ statementType: 'open_item', statementDate: 'd', startDate: 's', endDate: 'e' }),
    ).toEqual({
      statementType: 'open_item',
      statementDate: 'd',
    });
  });

  it('fetches a statement PDF as a blob and turns a 503 into a PDF service message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) =>
        new URL(req.url).pathname === '/api/ob/statements/1/pdf'
          ? new Response('%PDF', { status: 200, headers: { 'content-type': 'application/pdf' } })
          : new Response(JSON.stringify({ errors: [{ type: 'PDF_RENDER_FAILED' }] }), { status: 503 }),
      ),
    );
    const blob = await sds().savedStatementPdf('1');
    expect(blob.size).toBe(4);
    await expect(sds().savedStatementPdf('2')).rejects.toThrow(/PDF service is unavailable/);
  });

  it('public estimate calls send no auth header and a 401 does not sign out', async () => {
    const seen: Headers[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        seen.push(req.headers);
        return new Response(JSON.stringify({ errors: [{ type: 'ESTIMATE_LINK_NOT_FOUND' }] }), {
          status: 401,
        });
      }),
    );
    await expect(
      publicRequest('POST', '/api/ob/public/estimates/abc/accept', { name: 'Kim' }),
    ).rejects.toMatchObject({
      status: 401,
    });
    expect(seen[0]!.get('authorization')).toBeNull();
    expect(seen[0]!.get('organization-id')).toBeNull();
    expect(sds()).not.toBeNull();
    // Still signed in.
    expect(getSession()?.token).toBe('tok');
  });
});

describe('sample sessions', () => {
  it('report every module as not installed', async () => {
    setSession({ mode: 'demo', token: 'demo', organizationId: 'demo', email: '' });
    expect(await sds().modules()).toEqual({ estimates: false, delayed: false, statements: false });
    await expect(sds().estimates()).rejects.toThrow(/sample data/);
    setSession(null);
  });
});
