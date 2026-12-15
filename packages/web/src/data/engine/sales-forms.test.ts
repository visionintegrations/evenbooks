import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/errors';
import { stubEngine } from '@/test/stub-engine';
import type { RefundReceiptInput, SalesReceiptInput } from '../sales-forms';
import { resetDimensions } from './dimensions';
import {
  engineSalesForms,
  entryAmount,
  refundReceiptBody,
  refundReceiptEditBody,
  salesReceiptBody,
} from './sales-forms';
import { listTotals } from './customers';
import { NO_DIMENSIONS } from './dimensions';

const path = (req: Request) => new URL(req.url).pathname;

const base = {
  customerId: '9',
  date: '2026-12-14',
  number: '',
  lines: [{ productId: '4', description: 'Kayak tour', qty: 2, rate: 50, taxRateId: '3' }],
  discount: null,
  message: ' Thanks! ',
  memo: '',
  paymentMethod: 'check' as const,
  classId: '21',
  locationId: '31',
};
const receiptIn: SalesReceiptInput = { ...base, depositAccountId: '7', referenceNo: 'R-1' };
const refundIn: RefundReceiptInput = { ...base, refundAccountId: '8', checkNumber: '1001' };

const DIMS = {
  ...NO_DIMENSIONS,
  classes: { enabled: true, categoryId: '2', perTransaction: true, options: [] },
  locations: { enabled: true, categoryId: '3', label: 'Location', options: [] },
};

describe('P4c sales forms wire shape', () => {
  beforeEach(() => {
    resetDimensions();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('builds a closed sales receipt with tax, tags and the deposit account', () => {
    expect(salesReceiptBody(receiptIn, DIMS)).toEqual({
      customerId: 9,
      entries: [
        {
          index: 1,
          itemId: 4,
          description: 'Kayak tour',
          quantity: 2,
          rate: 50,
          taxRateId: 3,
          trackingCategories: [
            { categoryId: 2, optionId: 21 },
            { categoryId: 3, optionId: 31 },
          ],
        },
      ],
      discount: 0,
      receiptDate: '2026-12-14',
      depositAccountId: 7,
      referenceNo: 'R-1',
      receiptMessage: 'Thanks!',
      statement: undefined,
      closed: true,
    });
  });

  it('builds a refund receipt from the credit-note fields plus Refund from, method and check no.', () => {
    const body = refundReceiptBody(
      { ...refundIn, number: 'RR-9', discount: { kind: 'percent', value: 10 } },
      NO_DIMENSIONS,
    );
    expect(body).toMatchObject({
      customerId: 9,
      creditNoteDate: '2026-12-14',
      creditNoteNumber: 'RR-9',
      refundAccountId: 8,
      paymentMethod: 'check',
      checkNumber: '1001',
      note: 'Thanks!',
      discount: 10,
      discountType: 'percentage',
      open: true,
    });
    expect((body.entries as object[])[0]).not.toHaveProperty('trackingCategories');
  });

  it('edits only text fields of a refund receipt, the check no. as the reference', () => {
    expect(
      refundReceiptEditBody({ message: 'm', memo: '', paymentMethod: null, checkNumber: ' 77 ' }),
    ).toEqual({
      note: 'm',
      termsConditions: null,
      paymentMethod: null,
      checkNumber: '77',
      referenceNo: '77',
    });
  });

  it('creates a sales receipt with one idempotency key, then stores the payment method', async () => {
    const keys: (string | null)[] = [];
    const calls = stubEngine((req) => {
      const p = path(req);
      if (req.method === 'POST' && p === '/api/sale-receipts') {
        keys.push(req.headers.get('idempotency-key'));
        return { body: { id: 15, message: 'ok' } };
      }
      if (req.method === 'PUT' && p === '/api/ob/payment-details/sale_receipt/15')
        return { body: { payment_method: 'check' } };
      if (p === '/api/sale-receipts/15')
        return {
          body: {
            id: 15,
            receipt_number: 'SR-15',
            receipt_date: '2026-12-14T00:00:00',
            customer_id: 9,
            customer: { display_name: 'Harbor Kayaks' },
            deposit_account_id: 7,
            total: 108,
            entries: [{ item_id: 4, quantity: 2, rate: 50, amount: 100, tax_rate_id: 3 }],
          },
        };
      if (p === '/api/ob/payment-details/sale_receipt/15') return { body: { payment_method: 'check' } };
      if (p === '/api/voids') return { body: { data: [] } };
      return undefined;
    });
    const res = await engineSalesForms.createSalesReceipt(receiptIn, 'key-1');
    expect(keys).toEqual(['key-1']);
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ paymentMethod: 'check' });
    expect(res.paymentDetailsSaved).toBe(true);
    expect(res.receipt).toMatchObject({
      id: '15',
      number: 'SR-15',
      date: '2026-12-14',
      customerName: 'Harbor Kayaks',
      paymentMethod: 'check',
      total: 10_800,
      voided: false,
      lines: [{ productId: '4', qty: 2, rate: 50, amount: 10_000, taxRateId: '3' }],
    });
  });

  it('keeps the receipt when only the payment method fails to save', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (req.method === 'POST' && p === '/api/sale-receipts') return { body: { id: 16 } };
      if (req.method === 'PUT') return { status: 500, body: { message: 'down' } };
      if (p === '/api/sale-receipts/16')
        return {
          body: { id: 16, receipt_date: '2026-12-14', customer_id: 9, deposit_account_id: 7, total: 5 },
        };
      return undefined;
    });
    const res = await engineSalesForms.createSalesReceipt(receiptIn, 'key-2');
    expect(res.paymentDetailsSaved).toBe(false);
    expect(res.receipt.voided).toBe(false);
  });

  it('resolves the save when the void lookup fails after the receipt posted (no duplicate on retry)', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (req.method === 'POST' && p === '/api/sale-receipts') return { body: { id: 17 } };
      if (req.method === 'PUT') return { body: {} };
      if (p === '/api/sale-receipts/17')
        return {
          body: { id: 17, receipt_date: '2026-12-14', customer_id: 9, deposit_account_id: 7, total: 5 },
        };
      if (p === '/api/voids') return { status: 500, body: { message: 'Voids are unavailable.' } };
      return undefined;
    });
    const res = await engineSalesForms.createSalesReceipt(receiptIn, 'key-3');
    expect(res.receipt).toMatchObject({ id: '17', voided: false });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('resolves the save when the read-back fails after the receipt posted (no duplicate on retry)', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (req.method === 'POST' && p === '/api/sale-receipts')
        return { body: { id: 18, receipt_number: 'SR-18' } };
      if (req.method === 'PUT') return { body: {} };
      if (p === '/api/sale-receipts/18') return { status: 500, body: { message: 'down' } };
      return undefined;
    });
    const res = await engineSalesForms.createSalesReceipt(receiptIn, 'key-4');
    expect(res.paymentDetailsSaved).toBe(true);
    expect(res.receipt).toMatchObject({ id: '18', number: 'SR-18', paymentMethod: 'check', voided: false });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('voids a sales receipt through A1 and a refund receipt through ob, with the reason', async () => {
    const calls = stubEngine((req) =>
      req.method === 'POST' && path(req).endsWith('/void') ? { body: {} } : undefined,
    );
    await engineSalesForms.voidSalesReceipt('15', ' wrong customer ');
    await engineSalesForms.voidRefundReceipt('4', '');
    expect(calls.map((c) => [c.path, c.body])).toEqual([
      ['/api/sale-receipts/15/void', { reason: 'wrong customer' }],
      ['/api/ob/refund-receipts/4/void', {}],
    ]);
  });

  it('surfaces the engine refusal of a void (receipt in a bank deposit)', async () => {
    stubEngine(() => ({
      status: 400,
      body: {
        errors: [
          {
            type: 'DOCUMENT_HAS_DEPENDANTS',
            message: 'The receipt is included in a bank deposit.',
            statusCode: 400,
          },
        ],
      },
    }));
    const err = await engineSalesForms.voidSalesReceipt('15', '').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).codes).toContain('DOCUMENT_HAS_DEPENDANTS');
  });

  it('creates a refund receipt with the idempotency key and maps it back', async () => {
    const keys: (string | null)[] = [];
    stubEngine((req) => {
      if (req.method === 'POST' && path(req) === '/api/ob/refund-receipts') {
        keys.push(req.headers.get('idempotency-key'));
        return {
          body: {
            id: 4,
            refund_receipt_number: 'CN-00004',
            customer_id: 9,
            refund_account_id: 8,
            date: '2026-12-14',
            amount: 108,
            total: 108,
            payment_method: 'check',
            check_number: '1001',
            voided: false,
            entries: [{ item_id: 4, quantity: 2, rate: 50, tax_rate_id: 3 }],
          },
        };
      }
      return undefined;
    });
    const r = await engineSalesForms.createRefundReceipt(refundIn, 'key-3');
    expect(keys).toEqual(['key-3']);
    expect(r).toMatchObject({
      id: '4',
      number: 'CN-00004',
      refundAccountId: '8',
      checkNumber: '1001',
      paymentMethod: 'check',
      total: 10_800,
      lines: [{ amount: 10_000 }],
    });
  });

  it('lists refund receipts with voided ones and drops their credit memos from the credit memo rows', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (p === '/api/ob/refund-receipts')
        return {
          body: {
            data: [
              {
                id: 4,
                credit_note_id: 30,
                customer_id: 9,
                refund_account_id: 8,
                date: '2026-12-14',
                amount: 108,
              },
              {
                id: 5,
                credit_note_id: 31,
                customer_id: 9,
                refund_account_id: 8,
                date: '2026-12-13',
                amount: 20,
                voided: true,
              },
            ],
          },
        };
      if (p === '/api/credit-notes')
        return {
          body: {
            credit_notes: [
              { id: 30, credit_note_date: '2026-12-14', customer_id: 9, total: 108, credits_remaining: 0 },
              { id: 31, credit_note_date: '2026-12-13', customer_id: 9, total: 20, credits_remaining: 0 },
              {
                id: 32,
                credit_note_number: 'CN-32',
                credit_note_date: '2026-12-10',
                customer_id: 9,
                total: 54,
                credits_remaining: 24,
              },
            ],
          },
        };
      if (p === '/api/voids') return { body: { data: [] } };
      return undefined;
    });
    expect(await engineSalesForms.refundReceipts()).toMatchObject([
      { id: '4', total: 10_800, voided: false },
      { id: '5', total: 2000, voided: true },
    ]);
    expect(calls[0]?.search).toContain('include_voided=true');
    expect(await engineSalesForms.creditMemos({ customerId: '9' })).toEqual([
      {
        id: '32',
        number: 'CN-32',
        date: '2026-12-10',
        customerId: '9',
        customerName: '',
        total: 5400,
        remaining: 2400,
        voided: false,
      },
    ]);
  });

  it('marks voided sales receipts in the list with a zero amount', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/sale-receipts')
        return {
          body: {
            data: [
              { id: 1, receipt_number: 'SR-1', receipt_date: '2026-12-01', customer_id: 9, total: 50 },
              { id: 2, receipt_number: 'SR-2', receipt_date: '2026-12-02', customer_id: 8, total: 70 },
            ],
          },
        };
      if (p === '/api/voids') return { body: { data: [{ document_id: 1 }] } };
      return undefined;
    });
    expect(await engineSalesForms.salesReceipts({ customerId: '9' })).toEqual([
      {
        id: '1',
        number: 'SR-1',
        date: '2026-12-01',
        customerId: '9',
        customerName: '',
        total: 0,
        voided: true,
      },
    ]);
  });

  it('fails the receipt list and the receipt when the void lookup fails (never shows a voided one as live)', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/sale-receipts')
        return { body: { data: [{ id: 1, receipt_date: '2026-12-01', customer_id: 9, total: 50 }] } };
      if (p === '/api/sale-receipts/1')
        return {
          body: { id: 1, receipt_date: '2026-12-01', customer_id: 9, deposit_account_id: 7, total: 50 },
        };
      if (p === '/api/credit-notes') return { body: { credit_notes: [] } };
      if (p === '/api/ob/refund-receipts') return { body: { data: [] } };
      if (p === '/api/voids') return { status: 500, body: { message: 'Voids are unavailable.' } };
      return undefined;
    });
    await expect(engineSalesForms.salesReceipts()).rejects.toBeInstanceOf(ApiError);
    await expect(engineSalesForms.salesReceipt('1')).rejects.toBeInstanceOf(ApiError);
    await expect(engineSalesForms.creditMemos()).rejects.toBeInstanceOf(ApiError);
  });

  it('fails the credit memo rows when the refund receipt lookup fails (no duplicate memo rows)', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/credit-notes')
        return {
          body: { credit_notes: [{ id: 30, credit_note_date: '2026-12-14', customer_id: 9, total: 108 }] },
        };
      if (p === '/api/ob/refund-receipts') return { status: 500, body: { message: 'down' } };
      if (p === '/api/voids') return { body: { data: [] } };
      return undefined;
    });
    await expect(engineSalesForms.creditMemos()).rejects.toBeInstanceOf(ApiError);
  });

  it('reads line amounts in cents without a float dollar product', () => {
    expect(entryAmount({ amount: '12.345', quantity: 1, rate: 1 })).toBe(1235);
    // 3 × 0.1 is 0.30000000000000004 in floats; in cents it is exactly 30.
    expect(entryAmount({ amount: null, quantity: 3, rate: 0.1 })).toBe(30);
    expect(entryAmount({ quantity: '3', rate: '333.333' })).toBe(100_000);
    expect(entryAmount({ amount: '', quantity: 1.5, rate: 0.35 })).toBe(53);
  });

  it('reports sales receipt and credit memo totals for the list limit notice', async () => {
    stubEngine((req) => {
      const p = path(req);
      const total = (n: number) => ({ body: { data: [], pagination: { total: n } } });
      if (p === '/api/customers') return total(3);
      if (p === '/api/sale-invoices') return total(4);
      if (p === '/api/payments-received') return total(5);
      if (p === '/api/sale-receipts') return total(1200);
      if (p === '/api/credit-notes') return { status: 500, body: { message: 'down' } };
      return undefined;
    });
    expect(await listTotals()).toEqual({
      customers: 6,
      invoices: 4,
      payments: 5,
      salesReceipts: 1200,
      creditMemos: 0,
    });
  });
});
