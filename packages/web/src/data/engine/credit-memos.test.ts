import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import type { CreditMemoInput } from '../sales-forms';
import { NO_DIMENSIONS, resetDimensions } from './dimensions';
import {
  creditMemoBody,
  creditRefundBody,
  engineSalesForms,
  openCredits,
  receivePaymentBody,
} from './sales-forms';

const path = (req: Request) => new URL(req.url).pathname;

const memoIn: CreditMemoInput = {
  customerId: '9',
  date: '2026-12-14',
  number: '',
  lines: [{ productId: '4', description: 'Returned paddle', qty: 1, rate: 50, taxRateId: '3' }],
  discount: null,
  message: ' Sorry about that ',
  memo: 'Damaged',
  paymentMethod: null,
  classId: null,
  locationId: null,
};

describe('P4d credit memo wire shape', () => {
  beforeEach(() => {
    resetDimensions();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('builds an open credit memo (never a draft) with the message and statement note', () => {
    expect(creditMemoBody(memoIn, NO_DIMENSIONS)).toEqual({
      customerId: 9,
      entries: [{ index: 1, itemId: 4, description: 'Returned paddle', quantity: 1, rate: 50, taxRateId: 3 }],
      discount: 0,
      creditNoteDate: '2026-12-14',
      note: 'Sorry about that',
      termsConditions: 'Damaged',
      open: true,
    });
  });

  it('builds a refund in dollars from cents', () => {
    expect(
      creditRefundBody({
        accountId: '8',
        date: '2026-12-15',
        amount: 2_401,
        referenceNo: ' 1001 ',
        description: '',
      }),
    ).toEqual({
      fromAccountId: 8,
      date: '2026-12-15',
      amount: 24.01,
      referenceNo: '1001',
      description: undefined,
    });
  });

  it('builds the atomic receive-payment body: credit memos, unapplied payments, then the payment', () => {
    const body = receivePaymentBody({
      customerId: '9',
      payment: {
        customerId: '9',
        paymentDate: '2026-12-14',
        amount: 7_000,
        referenceNo: '',
        depositAccountId: '5',
        memo: '',
        entries: [
          { invoiceId: '1', amount: 7_000 },
          { invoiceId: '2', amount: 0 },
        ],
      },
      credits: [
        { kind: 'credit-memo', creditId: '30', entries: [{ invoiceId: '1', amount: 3_000 }] },
        { kind: 'payment', creditId: '12', entries: [{ invoiceId: '2', amount: 1_050 }] },
        { kind: 'credit-memo', creditId: '31', entries: [{ invoiceId: '1', amount: 0 }] },
      ],
    });
    expect(body).toEqual({
      customerId: 9,
      payment: expect.objectContaining({
        customerId: 9,
        amount: 70,
        entries: [{ invoiceId: 1, paymentAmount: 70 }],
      }),
      creditMemos: [{ creditNoteId: 30, entries: [{ invoiceId: 1, amount: 30 }] }],
      unappliedPayments: [{ paymentReceivedId: 12, entries: [{ invoiceId: 2, amount: 10.5 }] }],
    });
    expect(receivePaymentBody({ customerId: '9', payment: null, credits: [] }).payment).toBeNull();
  });

  it('lists open credits oldest first, without voided or used-up credit memos', () => {
    const memo = (id: string, date: string, remaining: number, voided = false) => ({
      id,
      number: `CM-${id}`,
      date,
      customerId: '9',
      customerName: 'Harbor Kayaks',
      total: 5_000,
      remaining,
      voided,
    });
    const credits = openCredits(
      [memo('1', '2026-12-10', 2_000), memo('2', '2026-12-01', 0), memo('3', '2026-11-01', 5_000, true)],
      [
        {
          paymentReceivedId: 12,
          paymentReceiveNo: 'P-12',
          paymentDate: '2026-12-05',
          amount: 100,
          unapplied: 25.5,
        },
      ],
    );
    expect(credits).toEqual([
      { kind: 'payment', id: '12', number: 'P-12', date: '2026-12-05', total: 10_000, remaining: 2_550 },
      { kind: 'credit-memo', id: '1', number: 'CM-1', date: '2026-12-10', total: 5_000, remaining: 2_000 },
    ]);
  });

  it('creates a credit memo with the Save click’s idempotency key and reads it back', async () => {
    const keys: (string | null)[] = [];
    const calls = stubEngine((req) => {
      const p = path(req);
      if (req.method === 'POST' && p === '/api/credit-notes') {
        keys.push(req.headers.get('idempotency-key'));
        return { body: { id: 30, message: 'ok' } };
      }
      if (p === '/api/credit-notes/30')
        return {
          body: {
            id: 30,
            credit_note_number: 'CN-30',
            credit_note_date: '2026-12-14',
            customer_id: 9,
            customer: { display_name: 'Harbor Kayaks' },
            total: 54,
            credits_remaining: 54,
            note: 'Sorry about that',
            entries: [{ item_id: 4, quantity: 1, rate: 50, amount: 50, tax_rate_id: 3 }],
          },
        };
      return undefined;
    });
    const memo = await engineSalesForms.createCreditMemo(memoIn, 'key-9');
    expect(keys).toEqual(['key-9']);
    // No void lookup right after the save: a failed lookup must not fail a posted save.
    expect(calls.some((c) => c.path === '/api/voids')).toBe(false);
    expect(memo).toMatchObject({
      id: '30',
      number: 'CN-30',
      total: 5_400,
      remaining: 5_400,
      message: 'Sorry about that',
      voided: false,
      lines: [{ productId: '4', amount: 5_000, taxRateId: '3' }],
    });
  });

  it('reads applied invoices and refunds, marking voided refunds', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/credit-notes/30/applied-invoices')
        return { body: [{ id: 7, invoice_id: 1, invoice_number: 'INV-1', amount: 30 }] };
      if (p === '/api/credit-notes/30/refunds')
        return {
          body: [
            {
              id: 3,
              date: '2026-12-15',
              amount: 24,
              reference_no: '1001',
              from_account_id: 8,
              from_account: { name: 'Checking' },
            },
            { id: 4, date: '2026-12-16', amount: 5, from_account_id: 8 },
          ],
        };
      if (p === '/api/voids') return { body: { data: [{ document_id: 4 }] } };
      return undefined;
    });
    const a = await engineSalesForms.creditMemoActivity('30');
    expect(a.applied).toEqual([{ id: '7', invoiceId: '1', invoiceNo: 'INV-1', amount: 3_000 }]);
    expect(a.refunds).toEqual([
      {
        id: '3',
        date: '2026-12-15',
        accountId: '8',
        accountName: 'Checking',
        referenceNo: '1001',
        amount: 2_400,
        voided: false,
      },
      {
        id: '4',
        date: '2026-12-16',
        accountId: '8',
        accountName: '',
        referenceNo: '',
        amount: 500,
        voided: true,
      },
    ]);
  });

  it('applies, unapplies, refunds and voids through the engine routes', async () => {
    const keys: Record<string, string | null> = {};
    const calls = stubEngine((req) => {
      keys[`${req.method} ${path(req)}`] = req.headers.get('idempotency-key');
      return { body: {} };
    });
    await engineSalesForms.applyCreditMemo(
      '30',
      [
        { invoiceId: '1', amount: 3_000 },
        { invoiceId: '2', amount: 0 },
      ],
      'apply-1',
    );
    await engineSalesForms.removeCreditApplication('7');
    await engineSalesForms.refundCreditMemo(
      '30',
      {
        accountId: '8',
        date: '2026-12-15',
        amount: 2_400,
        referenceNo: '',
        description: 'Refund',
      },
      'refund-1',
    );
    await engineSalesForms.voidCreditRefund('3', ' wrong account ');
    await engineSalesForms.voidCreditMemo('30', '');
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ['POST', '/api/credit-notes/30/apply-invoices', { entries: [{ invoiceId: 1, amount: 30 }] }],
      ['DELETE', '/api/credit-notes/applied-invoices/7', undefined],
      [
        'POST',
        '/api/credit-notes/30/refunds',
        { fromAccountId: 8, date: '2026-12-15', amount: 24, description: 'Refund' },
      ],
      ['POST', '/api/credit-notes/refunds/3/void', { reason: 'wrong account' }],
      ['POST', '/api/credit-notes/30/void', {}],
    ]);
    // The engine marks apply and refund @Idempotent(): one key per click, so a retry cannot post twice.
    expect(keys['POST /api/credit-notes/30/apply-invoices']).toBe('apply-1');
    expect(keys['POST /api/credit-notes/30/refunds']).toBe('refund-1');
  });

  it('resolves the save when the read-back fails after the credit memo posted (no duplicate on retry)', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (req.method === 'POST' && p === '/api/credit-notes')
        return { body: { id: 31, credit_note_number: 'CN-31', message: 'ok' } };
      if (p === '/api/credit-notes/31') return { status: 500, body: { message: 'down' } };
      return undefined;
    });
    const memo = await engineSalesForms.createCreditMemo(memoIn, 'key-10');
    expect(memo).toMatchObject({ id: '31', number: 'CN-31', customerId: '9', voided: false });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('posts credits with the payment in one call with one idempotency key', async () => {
    const keys: (string | null)[] = [];
    const calls = stubEngine((req) => {
      if (path(req) === '/api/ob/receive-payment') {
        keys.push(req.headers.get('idempotency-key'));
        return { body: { customer_id: 9, payment_received_id: null, credit_note_ids: [30] } };
      }
      return undefined;
    });
    const r = await engineSalesForms.receivePaymentWithCredits(
      {
        customerId: '9',
        payment: null,
        credits: [{ kind: 'credit-memo', creditId: '30', entries: [{ invoiceId: '1', amount: 3_000 }] }],
      },
      'key-2',
    );
    expect(r).toEqual({ paymentId: null });
    expect(keys).toEqual(['key-2']);
    expect(calls).toHaveLength(1);
  });

  it('combines open credit memos and unapplied payments for the Credits grid', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/credit-notes')
        return {
          body: {
            credit_notes: [
              {
                id: 30,
                credit_note_number: 'CN-30',
                credit_note_date: '2026-12-01',
                customer_id: 9,
                total: 54,
                credits_remaining: 24,
              },
              {
                id: 40,
                credit_note_number: 'CN-40',
                credit_note_date: '2026-12-02',
                customer_id: 8,
                total: 10,
                credits_remaining: 10,
              },
            ],
          },
        };
      if (p === '/api/ob/refund-receipts') return { body: { data: [] } };
      if (p === '/api/voids') return { body: { data: [] } };
      if (p === '/api/ob/customers/9/credits') return { body: { customer_id: 9, credits: [], total: 0 } };
      return undefined;
    });
    expect(await engineSalesForms.customerCredits('9')).toEqual([
      { kind: 'credit-memo', id: '30', number: 'CN-30', date: '2026-12-01', total: 5_400, remaining: 2_400 },
    ]);
  });
});
