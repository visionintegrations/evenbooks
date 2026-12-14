import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import type { Dimensions } from '../types';
import { mapBillableCharge } from './billable';
import { engineSource } from './index';
import { invoiceBody } from './invoices';
import { billBody, expenseBody, mapBillDetail, mapExpenseDetail } from './purchases';

const NO_DIMS: Dimensions = {
  classes: { enabled: false, categoryId: null, perTransaction: false, options: [] },
  locations: { enabled: false, categoryId: null, label: 'Location', options: [] },
};

const RAW_CHARGE = {
  id: 5,
  source_type: 'expense',
  source_id: 12,
  source_line_index: 1,
  source_date: '2026-12-02',
  source_number: 'R-9',
  project_id: null,
  customer_id: 3,
  description: 'Materials',
  cost_amount: 200.5,
  currency_code: 'USD',
  status: 'unbilled',
  markup_percent: null,
  markup_amount: 0,
  invoice_id: null,
  invoice_line_index: null,
  billed_at: null,
};

describe('engine billable expenses (M7-3b)', () => {
  beforeEach(() => setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' }));
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('reads and saves the settings (camelCase body, string ids)', async () => {
    const calls = stubEngine((req, body) =>
      req.method === 'GET'
        ? {
            body: {
              enabled: true,
              default_markup_percent: 12.5,
              income_account_id: 40,
              markup_account_id: null,
            },
          }
        : { body: { ...(body as object), enabled: true, income_account_id: 41 } },
    );
    expect(await engineSource.billableSettings()).toEqual({
      enabled: true,
      defaultMarkupPercent: 12.5,
      incomeAccountId: '40',
      markupAccountId: null,
    });
    const saved = await engineSource.saveBillableSettings({
      enabled: true,
      defaultMarkupPercent: 10,
      incomeAccountId: null,
      markupAccountId: '42',
    });
    expect(calls[1]).toMatchObject({
      method: 'PUT',
      path: '/api/ob/billable/settings',
      body: { enabled: true, defaultMarkupPercent: 10, incomeAccountId: null, markupAccountId: 42 },
    });
    expect(saved.incomeAccountId).toBe('41');
  });

  it('treats an engine without the module as billable off', async () => {
    stubEngine(() => undefined);
    expect(await engineSource.billableSettings()).toEqual({
      enabled: false,
      defaultMarkupPercent: 0,
      incomeAccountId: null,
      markupAccountId: null,
    });
  });

  it('lists a customer’s unbilled charges in cents', async () => {
    const calls = stubEngine(() => ({ body: { data: [RAW_CHARGE] } }));
    const rows = await engineSource.billableCharges({ customerId: '3', status: 'unbilled' });
    expect(calls[0]!.path).toBe('/api/ob/billable-charges');
    expect(calls[0]!.search).toContain('customer_id=3');
    expect(calls[0]!.search).toContain('status=unbilled');
    expect(rows).toEqual([
      {
        id: '5',
        sourceType: 'expense',
        sourceId: '12',
        sourceLineIndex: 1,
        sourceDate: '2026-12-02',
        sourceNumber: 'R-9',
        projectId: null,
        customerId: '3',
        description: 'Materials',
        cost: 20050,
        currencyCode: 'USD',
        status: 'unbilled',
        markupPercent: null,
        markupAmount: 0,
        invoiceId: null,
      },
    ]);
  });

  it('reads one charge', async () => {
    const calls = stubEngine(() => ({ body: { ...RAW_CHARGE, status: 'billed', invoice_id: 8 } }));
    const c = await engineSource.billableCharge('5');
    expect(calls[0]!.path).toBe('/api/ob/billable-charges/5');
    expect(c).toMatchObject({ status: 'billed', invoiceId: '8' });
  });

  it('maps camelised raw rows with numeric strings', () => {
    expect(
      mapBillableCharge({
        id: 1,
        sourceType: 'bill',
        sourceId: 2,
        sourceLineIndex: 3,
        sourceDate: '2026-12-01T00:00:00.000Z',
        sourceNumber: null,
        projectId: 7,
        customerId: 4,
        description: null,
        costAmount: '10.005',
        currencyCode: 'USD',
        status: 'billed',
        markupPercent: '10.000',
        markupAmount: '1.00',
        invoiceId: 9,
      }),
    ).toMatchObject({
      sourceDate: '2026-12-01',
      projectId: '7',
      cost: 1001,
      markupPercent: 10,
      markupAmount: 100,
    });
  });

  it('sends picked charges on the B3 invoice endpoint next to the delayed ids, never as entries', async () => {
    const input = {
      customerId: '3',
      invoiceDate: '2026-12-10',
      dueDate: '2027-01-09',
      invoiceNo: '',
      poNumber: '',
      message: '',
      discount: null,
      lines: [],
      billableCharges: [{ id: '5', markupPercent: 10 }],
    };
    expect(invoiceBody(input)).toMatchObject({ billableCharges: [{ id: 5, markupPercent: 10 }] });
    expect(invoiceBody(input).entries).toEqual([]);
    const calls = stubEngine(() => ({ body: { id: 77, invoice_no: 'INV-1' } }));
    await engineSource.saveInvoice(null, input);
    await engineSource.saveInvoice('77', input);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/ob/sale-invoices',
      'PUT /api/ob/sale-invoices/77',
    ]);
  });

  it('sends billable fields on expense categories and bill entries when the line carries them', () => {
    const exp = expenseBody(
      {
        payeeId: '',
        paymentAccountId: '1',
        paymentDate: '2026-12-10',
        refNo: '',
        memo: '',
        locationId: null,
        lines: [
          {
            accountId: '2',
            description: '',
            amount: 100,
            classId: null,
            billable: true,
            billableCustomerId: '3',
          },
          { accountId: '2', description: '', amount: 100, classId: null },
        ],
      },
      NO_DIMS,
    );
    const cats = exp.categories as Record<string, unknown>[];
    expect(cats[0]).toMatchObject({ billable: true, billableCustomerId: 3 });
    expect(cats[1]).not.toHaveProperty('billable');
    const bill = billBody(
      {
        vendorId: '1',
        billDate: '2026-12-10',
        dueDate: '2026-12-10',
        billNo: 'B1',
        memo: '',
        locationId: null,
        categoryLines: [
          {
            accountId: '2',
            description: 'x',
            amount: 100,
            classId: null,
            billable: false,
            billableCustomerId: null,
          },
        ],
        itemLines: [
          {
            productId: '9',
            description: '',
            qty: 1,
            rate: 5,
            classId: null,
            billable: true,
            billableCustomerId: '4',
          },
        ],
      },
      NO_DIMS,
    );
    const entries = bill.entries as Record<string, unknown>[];
    expect(entries[0]).toMatchObject({ billable: false, billableCustomerId: null });
    expect(entries[1]).toMatchObject({ billable: true, billableCustomerId: 4 });
  });

  it('reads billable fields back from expenses and bills', () => {
    const exp = mapExpenseDetail(
      {
        id: 1,
        paymentDate: '2026-12-10',
        paymentAccountId: 1,
        categories: [
          { index: 1, expenseAccountId: 2, amount: 1, billable: true, billableCustomerId: 3 },
          { index: 2, expenseAccountId: 2, amount: 1 },
        ],
      },
      NO_DIMS,
      new Map(),
    );
    expect(exp.lines[0]).toMatchObject({ billable: true, billableCustomerId: '3' });
    expect(exp.lines[1]).not.toHaveProperty('billable');
    const bill = mapBillDetail(
      {
        id: 1,
        vendorId: 1,
        billDate: '2026-12-10',
        entries: [
          { index: 1, costAccountId: 2, quantity: 1, rate: 1, billable: 1, billableCustomerId: 3 },
          { index: 2, itemId: 9, quantity: 1, rate: 1, billable: false, billableCustomerId: null },
        ],
      },
      NO_DIMS,
    );
    expect(bill.categoryLines[0]).toMatchObject({ billable: true, billableCustomerId: '3' });
    expect(bill.itemLines[0]).toMatchObject({ billable: false, billableCustomerId: null });
  });
});
