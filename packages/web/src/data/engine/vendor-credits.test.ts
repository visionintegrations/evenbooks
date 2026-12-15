import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import type { VendorCreditInput } from '../vendor-credits';
import { NO_DIMENSIONS, resetDimensions } from './dimensions';
import { engineVendorCredits, mapVendorCredit, refundBody, vendorCreditBody } from './vendor-credits';

const path = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

const input: VendorCreditInput = {
  vendorId: '7',
  date: '2026-12-14',
  refNo: ' VC-88 ',
  memo: 'Returned paper',
  locationId: null,
  categoryLines: [{ accountId: '1021', description: 'Supplies', amount: 5_000, classId: null }],
  itemLines: [{ productId: '4', description: '', qty: 2, rate: 12.5, classId: null }],
};

describe('P4d vendor credits wire shape', () => {
  beforeEach(() => {
    resetDimensions();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('builds a posted vendor credit with the bill line shape', () => {
    expect(vendorCreditBody(input, NO_DIMENSIONS)).toEqual({
      vendorId: 7,
      vendorCreditDate: '2026-12-14',
      referenceNo: 'VC-88',
      note: 'Returned paper',
      open: true,
      entries: [
        { index: 1, costAccountId: 1021, description: 'Supplies', quantity: 1, rate: 50 },
        { index: 2, itemId: 4, quantity: 2, rate: 12.5 },
      ],
    });
  });

  it('builds a refund in decimal units from cents', () => {
    expect(
      refundBody({ accountId: '3', date: '2026-12-15', amount: 1_234, referenceNo: '', description: ' x ' }),
    ).toEqual({ depositAccountId: 3, date: '2026-12-15', amount: 12.34, description: 'x' });
  });

  it('reads the lines back like a bill: category lines and item lines', () => {
    const c = mapVendorCredit(
      {
        id: 5,
        vendorCreditNumber: 'VC-00005',
        referenceNo: 'R-1',
        vendorCreditDate: '2026-12-14T00:00:00Z',
        vendorId: 7,
        vendor: { displayName: 'Harbor Paper' },
        total: 75,
        creditsRemaining: 25.5,
        entries: [
          {
            id: 1,
            index: 1,
            costAccountId: 1021,
            description: 'Supplies',
            quantity: 1,
            rate: 50,
            amount: 50,
          },
          { id: 2, index: 2, itemId: 4, quantity: 2, rate: 12.5, amount: 25 },
        ] as never,
      },
      NO_DIMENSIONS,
      false,
    );
    expect(c).toMatchObject({
      id: '5',
      number: 'VC-00005',
      refNo: 'R-1',
      date: '2026-12-14',
      vendorName: 'Harbor Paper',
      total: 7_500,
      remaining: 2_550,
      voided: false,
    });
    expect(c.categoryLines).toMatchObject([{ accountId: '1021', amount: 5_000 }]);
    expect(c.itemLines).toMatchObject([{ productId: '4', qty: 2, rate: 12.5 }]);
  });

  it('lists vendor credits sorted by the credit_date field, voided ones at zero', async () => {
    const calls = stubEngine((req) => {
      if (path(req) === 'GET /api/voids') return { body: { data: [{ document_id: 2 }] } };
      if (path(req) === 'GET /api/vendor-credits')
        return {
          body: {
            data: [
              { id: 1, vendor_id: 7, vendor_credit_date: '2026-12-01', total: 10, credits_remaining: 4 },
              { id: 2, vendor_id: 7, vendor_credit_date: '2026-12-02', total: 20, credits_remaining: 20 },
              { id: 3, vendor_id: 8, vendor_credit_date: '2026-12-03', total: 30, credits_remaining: 30 },
            ],
          },
        };
      return undefined;
    });
    const rows = await engineVendorCredits.vendorCredits({ vendorId: '7' });
    expect(rows.map((r) => [r.id, r.total, r.remaining, r.voided])).toEqual([
      ['1', 1_000, 400, false],
      ['2', 0, 0, true],
    ]);
    const list = calls.find((c) => c.path === '/api/vendor-credits')!;
    expect(list.search).toContain('column_sort_by=credit_date');
    expect(calls.find((c) => c.path === '/api/voids')!.search).toContain('document_type=VendorCredit');
  });

  it('fails the list when the void lookup fails (a voided credit never shows as live)', async () => {
    stubEngine((req) =>
      path(req) === 'GET /api/voids' ? { status: 500, body: { message: 'down' } } : { body: { data: [] } },
    );
    await expect(engineVendorCredits.vendorCredits()).rejects.toThrow();
  });

  it('creates with the Save click’s idempotency key', async () => {
    let key: string | null = null;
    stubEngine((req) => {
      if (path(req) === 'POST /api/vendor-credits') {
        key = req.headers.get('Idempotency-Key');
        return { status: 201, body: { id: 12, vendor_credit_number: 'VC-00012' } };
      }
      return { body: { data: [] } };
    });
    expect(await engineVendorCredits.createVendorCredit(input, 'click-1')).toEqual({
      id: '12',
      number: 'VC-00012',
    });
    expect(key).toBe('click-1');
  });

  it('applies, removes, refunds and voids through the engine routes', async () => {
    const keys: Record<string, string | null> = {};
    const calls = stubEngine((req) => {
      keys[path(req)] = req.headers.get('Idempotency-Key');
      if (path(req) === 'GET /api/vendor-credits/5/refund')
        return {
          body: [{ id: 9, date: '2026-12-15', amount: 5, deposit_account_id: 3, reference_no: 'D-1' }],
        };
      if (path(req) === 'GET /api/voids') return { body: { data: [{ document_id: 9 }] } };
      if (path(req) === 'GET /api/vendor-credits/5/applied-bills')
        return { body: [{ id: 4, bill_id: 11, amount: 7.25, bill_number: 'B-11' }] };
      return { status: 200, body: {} };
    });
    await engineVendorCredits.applyToBills(
      '5',
      [
        { billId: '11', amount: 725 },
        { billId: '12', amount: 0 },
      ],
      'apply-1',
    );
    await engineVendorCredits.removeApplication('4');
    await engineVendorCredits.recordRefund(
      '5',
      { accountId: '3', date: '2026-12-15', amount: 500, referenceNo: 'D-1', description: '' },
      'refund-1',
    );
    await engineVendorCredits.voidRefund('9', ' wrong ');
    await engineVendorCredits.voidVendorCredit('5', '');
    expect(await engineVendorCredits.applications('5')).toEqual([
      { id: '4', billId: '11', billNo: 'B-11', amount: 725 },
    ]);
    expect(await engineVendorCredits.refunds('5')).toEqual([
      { id: '9', date: '2026-12-15', amount: 500, accountId: '3', referenceNo: 'D-1', voided: true },
    ]);
    expect(calls.slice(0, 5).map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/vendor-credits/5/apply-to-bills', { entries: [{ billId: 11, amount: 7.25 }] }],
      ['DELETE', '/api/vendor-credits/applied-bills/4', undefined],
      [
        'POST',
        '/api/vendor-credits/5/refund',
        // The vendor-credit refund DTO has no reference no.: it is not sent.
        { depositAccountId: 3, date: '2026-12-15', amount: 5 },
      ],
      ['POST', '/api/vendor-credits/refunds/9/void', { reason: 'wrong' }],
      ['POST', '/api/vendor-credits/5/void', {}],
    ]);
    // The engine marks apply and refund @Idempotent(): one key per click, so a retry cannot post twice.
    expect(keys['POST /api/vendor-credits/5/apply-to-bills']).toBe('apply-1');
    expect(keys['POST /api/vendor-credits/5/refund']).toBe('refund-1');
  });

  it('reads the bill number from the bill when the applied-bills row has none (engine transformer gap)', async () => {
    stubEngine((req) => {
      const p = new URL(req.url).pathname;
      if (p === '/api/vendor-credits/5/applied-bills')
        return { body: [{ id: 4, bill_id: 11, amount: 7.25 }] };
      if (p === '/api/bills/11') return { body: { id: 11, bill_number: 'SP-2' } };
      return undefined;
    });
    expect(await engineVendorCredits.applications('5')).toEqual([
      { id: '4', billId: '11', billNo: 'SP-2', amount: 725 },
    ]);
  });
});
