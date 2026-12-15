import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { engineSource } from './index';
import { billPaymentEditBody, mapPaymentDetail } from './find-fix';

const path = (req: Request) => new URL(req.url).pathname;

const rawPayment = {
  id: 12,
  payment_receive_no: 'PR-12',
  customer_id: 5,
  customer: { display_name: 'Cove Kite Shop' },
  payment_date: '2026-12-05T00:00:00.000Z',
  amount: 100,
  reference_no: 'CHK-9',
  deposit_account_id: 30,
  statement: 'Thanks',
  entries: [
    {
      invoice_id: 7,
      payment_amount: 60,
      invoice: {
        id: 7,
        invoice_no: '1001',
        customer_id: 5,
        invoice_date: '2026-11-01',
        due_date: '2026-12-01',
        total: 150,
        due_amount: 90,
      },
    },
  ],
};

const rawBillPayment = {
  id: 21,
  payment_number: 'BP-21',
  vendor_id: 8,
  vendor: { display_name: 'Pine Ridge Supply' },
  payment_date: '2026-12-03',
  payment_account_id: 40,
  statement: null,
  amount: 75.5,
  entries: [
    {
      bill_id: 3,
      payment_amount: 75.5,
      bill: {
        id: 3,
        bill_number: 'B-3',
        vendor_id: 8,
        bill_date: '2026-11-20',
        due_date: '2026-12-20',
        amount: 200,
        due_amount: 124.5,
      },
    },
  ],
};

describe('engine find and fix (M8 P6)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('searches the engine and maps hits to cents', async () => {
    const calls = stubEngine((req) =>
      path(req) === '/api/search'
        ? {
            body: {
              query: '1001',
              results: [
                {
                  type: 'invoice',
                  id: 7,
                  title: 'Invoice #1001',
                  subtitle: 'Cove Kite Shop',
                  amount: 90.5,
                  date: '2026-11-01',
                  matched_on: 'number',
                  score: 100,
                },
              ],
            },
          }
        : undefined,
    );
    const hits = await engineSource.search(' 1001 ', 10);
    expect(calls[0]!.search).toContain('q=1001');
    expect(calls[0]!.search).toContain('limit=10');
    expect(hits).toEqual([
      {
        type: 'invoice',
        id: '7',
        title: 'Invoice #1001',
        subtitle: 'Cove Kite Shop',
        amount: 9_050,
        date: '2026-11-01',
        matchedOn: 'number',
      },
    ]);
    expect(await engineSource.search('   ')).toEqual([]);
  });

  it('opens a payment: applied invoices carry this payment back in their open balance', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/payments-received/12') return { body: rawPayment };
      if (p === '/api/sale-invoices/receivable')
        return {
          body: [
            {
              id: 7,
              invoice_no: '1001',
              customer_id: 5,
              invoice_date: '2026-11-01',
              due_date: '2026-12-01',
              total: 150,
              due_amount: 90,
            },
            {
              id: 9,
              invoice_no: '1002',
              customer_id: 5,
              invoice_date: '2026-11-15',
              due_date: '2026-12-15',
              total: 40,
              due_amount: 40,
            },
          ],
        };
      if (p === '/api/voids') return { body: { data: [] } };
      return undefined;
    });
    const d = await engineSource.payment('12');
    expect(d).toMatchObject({
      id: '12',
      paymentNo: 'PR-12',
      customerId: '5',
      customerName: 'Cove Kite Shop',
      paymentDate: '2026-12-05',
      amount: 10_000,
      referenceNo: 'CHK-9',
      depositAccountId: '30',
      memo: 'Thanks',
      voided: false,
      entries: [{ invoiceId: '7', amount: 6_000 }],
    });
    expect(d.invoices.map((i) => [i.id, i.balance])).toEqual([
      ['7', 15_000],
      ['9', 4_000],
    ]);
  });

  it('a voided payment is flagged and does not add its part to the balance again', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/payments-received/12') return { body: { ...rawPayment, amount: 0 } };
      if (p === '/api/sale-invoices/receivable') return { body: [] };
      if (p === '/api/voids')
        return { body: { data: [{ document_id: 12, document_type: 'PaymentReceive' }] } };
      return undefined;
    });
    const d = await engineSource.payment('12');
    expect(d.voided).toBe(true);
    expect(d.invoices[0]!.balance).toBe(9_000);
  });

  it('fails closed when the void status cannot be read (403 or network): flagged unknown, never plain editable', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/payments-received/12') return { body: rawPayment };
      if (p === '/api/bill-payments/21') return { body: rawBillPayment };
      if (p === '/api/sale-invoices/receivable' || p === '/api/bills') return { body: [] };
      if (p === '/api/voids') return { status: 403, body: { message: 'Forbidden' } };
      return undefined;
    });
    const d = await engineSource.payment('12');
    expect(d.voidUnknown).toBe(true);
    const b = await engineSource.billPayment('21');
    expect(b.voidUnknown).toBe(true);
  });

  it('a known void status is not flagged unknown', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/payments-received/12') return { body: rawPayment };
      if (p === '/api/sale-invoices/receivable') return { body: [] };
      if (p === '/api/voids') return { body: { data: [] } };
      return undefined;
    });
    expect((await engineSource.payment('12')).voidUnknown).toBeFalsy();
  });

  it('an applied invoice the engine did not return comes back as a locked (read-only) row', () => {
    const d = mapPaymentDetail(
      {
        id: 12,
        customerId: 5,
        paymentDate: '2026-12-05',
        amount: 100,
        depositAccountId: 30,
        entries: [
          {
            invoiceId: 7,
            paymentAmount: 60,
            invoice: {
              id: 7,
              invoiceNo: '1001',
              customerId: 5,
              invoiceDate: '2026-11-01',
              dueDate: '2026-12-01',
              total: 150,
              dueAmount: 90,
            },
          },
          { invoiceId: 8, paymentAmount: 40, invoice: null },
        ],
      },
      [],
      false,
    );
    expect(d.invoices.find((i) => i.id === '7')?.locked).toBeFalsy();
    expect(d.invoices.find((i) => i.id === '8')).toMatchObject({ locked: true, balance: 4_000 });
  });

  it('edits with PUT and voids with the A1 endpoint, never DELETE', async () => {
    const calls = stubEngine((req) => {
      const p = path(req);
      if (req.method === 'PUT' && p === '/api/payments-received/12') return { body: { id: 12 } };
      if (req.method === 'POST' && p === '/api/payments-received/12/void') return { body: { data: {} } };
      if (req.method === 'PUT' && p === '/api/bill-payments/21') return { body: { id: 21 } };
      if (req.method === 'POST' && p === '/api/bill-payments/21/void') return { body: { data: {} } };
      return undefined;
    });
    await engineSource.updatePayment('12', {
      customerId: '5',
      paymentDate: '2026-12-05',
      amount: 7_000,
      referenceNo: '',
      depositAccountId: '30',
      memo: '',
      entries: [
        { invoiceId: '7', amount: 7_000 },
        { invoiceId: '9', amount: 0 },
      ],
    });
    await engineSource.voidPayment('12', ' Bounced ');
    await engineSource.updateBillPayment('21', {
      vendorId: '8',
      paymentAccountId: '40',
      paymentDate: '2026-12-03',
      paymentNo: 'BP-21',
      memo: '',
      entries: [{ billId: '3', amount: 5_000 }],
    });
    await engineSource.voidBillPayment('21');
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'PUT /api/payments-received/12',
      'POST /api/payments-received/12/void',
      'PUT /api/bill-payments/21',
      'POST /api/bill-payments/21/void',
    ]);
    expect(calls[0]!.body).toMatchObject({
      customerId: 5,
      amount: 70,
      entries: [{ invoiceId: 7, paymentAmount: 70 }],
    });
    expect(calls[1]!.body).toEqual({ reason: 'Bounced' });
    expect(calls[3]!.body).toEqual({});
  });

  it('opens a bill payment with its bills and the vendor’s other open bills', async () => {
    stubEngine((req) => {
      const p = path(req);
      if (p === '/api/bill-payments/21') return { body: rawBillPayment };
      if (p === '/api/bills')
        return {
          body: {
            data: [
              {
                id: 3,
                bill_number: 'B-3',
                vendor_id: 8,
                bill_date: '2026-11-20',
                due_date: '2026-12-20',
                amount: 200,
                due_amount: 124.5,
                is_open: true,
              },
              {
                id: 4,
                bill_number: 'B-4',
                vendor_id: 8,
                bill_date: '2026-11-25',
                due_date: '2026-12-25',
                amount: 50,
                due_amount: 50,
                is_open: true,
              },
              {
                id: 5,
                bill_number: 'X-5',
                vendor_id: 99,
                bill_date: '2026-11-25',
                due_date: '2026-12-25',
                amount: 50,
                due_amount: 50,
                is_open: true,
              },
            ],
          },
        };
      if (p === '/api/voids') return { body: { data: [] } };
      return undefined;
    });
    const d = await engineSource.billPayment('21');
    expect(d).toMatchObject({
      id: '21',
      paymentNo: 'BP-21',
      vendorId: '8',
      vendorName: 'Pine Ridge Supply',
      paymentAccountId: '40',
      amount: 7_550,
      entries: [{ billId: '3', amount: 7_550 }],
    });
    expect(d.bills.map((b) => [b.id, b.balance])).toEqual([
      ['3', 20_000],
      ['4', 5_000],
    ]);
  });

  it('bill payment body: amount is the sum of the bills paid, unpaid bills dropped', () => {
    expect(
      billPaymentEditBody({
        vendorId: '8',
        paymentAccountId: '40',
        paymentDate: '2026-12-03',
        paymentNo: ' ',
        memo: 'Fixed',
        entries: [
          { billId: '3', amount: 5_000 },
          { billId: '4', amount: 0 },
          { billId: '6', amount: 1_025 },
        ],
      }),
    ).toEqual({
      vendorId: 8,
      paymentAccountId: 40,
      paymentDate: '2026-12-03',
      paymentNumber: undefined,
      statement: 'Fixed',
      amount: 60.25,
      entries: [
        { billId: 3, paymentAmount: 50 },
        { billId: 6, paymentAmount: 10.25 },
      ],
    });
  });
});
