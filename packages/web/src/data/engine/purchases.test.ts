import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import type { Dimensions } from '../types';
import { accountBody, listAccounts, listDetailTypes, resetDetailTypes, saveAccount } from './accounts';
import { dimensions, NO_DIMENSIONS, resetDimensions, tagsFrom, trackingFor } from './dimensions';
import { engineSource } from './index';
import { billBody, expenseBody, mapBillDetail } from './purchases';

const DIMS: Dimensions = {
  classes: { enabled: true, categoryId: '11', perTransaction: false, options: [] },
  locations: { enabled: true, categoryId: '12', label: 'Location', options: [] },
};

const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

describe('purchases and accounts on the engine', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    resetDimensions();
    resetDetailTypes();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('expense body matches CommandExpenseDto: categories, cents → decimals, publish, tags', () => {
    const body = expenseBody(
      {
        payeeId: '4',
        paymentAccountId: '1000',
        paymentDate: '2026-12-10',
        refNo: ' 1001 ',
        memo: '',
        locationId: '31',
        lines: [
          { accountId: '1020', description: 'Paper', amount: 1235, classId: '21' },
          { accountId: '1021', description: '', amount: 10, classId: null },
        ],
      },
      DIMS,
    );
    expect(body).toEqual({
      paymentDate: '2026-12-10',
      paymentAccountId: 1000,
      payeeId: 4,
      referenceNo: '1001',
      description: '',
      publish: true,
      categories: [
        {
          index: 1,
          expenseAccountId: 1020,
          amount: 12.35,
          description: 'Paper',
          trackingCategories: [
            { categoryId: 11, optionId: 21 },
            { categoryId: 12, optionId: 31 },
          ],
        },
        {
          index: 2,
          expenseAccountId: 1021,
          amount: 0.1,
          description: undefined,
          trackingCategories: [{ categoryId: 12, optionId: 31 }],
        },
      ],
    });
    // Without A2 no tags are sent at all, and a blank payee is omitted.
    const plain = expenseBody(
      {
        payeeId: '',
        paymentAccountId: '1',
        paymentDate: 'd',
        refNo: '',
        memo: '',
        locationId: '31',
        lines: [{ accountId: '2', description: '', amount: 100, classId: '21' }],
      },
      NO_DIMENSIONS,
    );
    expect(plain).not.toHaveProperty('payeeId');
    expect((plain.categories as object[])[0]).not.toHaveProperty('trackingCategories');
  });

  it('bill body matches CommandBillDto/BillEntryDto: category lines use costAccountId, item lines itemId', () => {
    const body = billBody(
      {
        vendorId: '7',
        billDate: '2026-12-01',
        dueDate: '2026-12-31',
        billNo: ' B-9 ',
        memo: 'Dec',
        locationId: null,
        categoryLines: [{ accountId: '1021', description: 'Rent', amount: 20_000, classId: null }],
        itemLines: [{ productId: '5', description: 'Paper', qty: 2, rate: 50, classId: '21' }],
      },
      DIMS,
    );
    expect(body).toEqual({
      vendorId: 7,
      billDate: '2026-12-01',
      dueDate: '2026-12-31',
      billNumber: 'B-9',
      note: 'Dec',
      open: true,
      entries: [
        { index: 1, costAccountId: 1021, description: 'Rent', quantity: 1, rate: 200 },
        {
          index: 2,
          itemId: 5,
          description: 'Paper',
          quantity: 2,
          rate: 50,
          trackingCategories: [{ categoryId: 11, optionId: 21 }],
        },
      ],
    });
  });

  it('maps a saved bill back into category and item lines with tags', () => {
    const d = mapBillDetail(
      {
        id: 3,
        billNumber: 'B-1',
        vendorId: 7,
        billDate: '2026-12-01',
        dueDate: '2026-12-31',
        total: 300,
        dueAmount: 260,
        paymentAmount: 40,
        isOpen: true,
        entries: [
          {
            index: 2,
            itemId: 5,
            quantity: 2,
            rate: 50,
            amount: 100,
            trackingCategories: [{ categoryId: 11, optionId: 21 }],
          },
          {
            index: 1,
            costAccountId: 1021,
            description: 'Rent',
            quantity: 1,
            rate: 200.005,
            amount: 200.005,
            trackingCategories: [{ categoryId: 12, optionId: 31 }],
          },
        ],
      },
      DIMS,
    );
    expect(d.total).toBe(30_000);
    expect(d.balance).toBe(26_000);
    expect(d.locationId).toBe('31');
    expect(d.categoryLines).toEqual([
      { accountId: '1021', description: 'Rent', amount: 20_001, classId: null },
    ]);
    expect(d.itemLines[0]).toMatchObject({ productId: '5', qty: 2, rate: 50, amount: 10_000, classId: '21' });
  });

  it('M7-3c: carries entry ids from load to an edit save, never on create, each id once', () => {
    const d = mapBillDetail(
      {
        id: 3,
        vendorId: 7,
        billDate: '2026-12-01',
        entries: [
          { id: 41, index: 1, costAccountId: 1021, description: 'Rent', quantity: 1, rate: 200 },
          { id: 42, index: 2, itemId: 5, quantity: 2, rate: 50 },
        ],
      },
      DIMS,
    );
    expect(d.categoryLines[0]!.entryId).toBe('41');
    expect(d.itemLines[0]!.entryId).toBe('42');
    const input = {
      vendorId: '7',
      billDate: '2026-12-01',
      dueDate: '2026-12-31',
      billNo: 'B-1',
      memo: '',
      locationId: null,
      categoryLines: d.categoryLines,
      // A new line, and a copy of line 42 that must not reuse its id.
      itemLines: [
        ...d.itemLines,
        { productId: '5', description: '', qty: 1, rate: 50, classId: null },
        d.itemLines[0]!,
      ],
    };
    const ids = (body: Record<string, unknown>) => (body.entries as { id?: number }[]).map((e) => e.id);
    expect(ids(billBody(input, DIMS, true))).toEqual([41, 42, undefined, undefined]);
    expect(ids(billBody(input, DIMS))).toEqual([undefined, undefined, undefined, undefined]);
    const exp = {
      payeeId: '7',
      paymentAccountId: '1000',
      paymentDate: '2026-12-01',
      refNo: '',
      memo: '',
      locationId: null,
      lines: [{ entryId: '61', accountId: '1021', description: '', amount: 500, classId: null }],
    };
    const cats = (body: Record<string, unknown>) => (body.categories as { id?: number }[]).map((c) => c.id);
    expect(cats(expenseBody(exp, DIMS, true))).toEqual([61]);
    expect(cats(expenseBody(exp, DIMS))).toEqual([undefined]);
  });

  it('M8 P7: editing an attached bill or expense (memo only) sends its files again, so they stay linked', () => {
    const files = [
      { key: 'org/receipt.pdf', originName: 'receipt.pdf', size: 5, mimeType: 'application/pdf' },
    ];
    const d = mapBillDetail(
      {
        id: 3,
        vendorId: 7,
        billDate: '2026-12-01',
        entries: [{ id: 41, index: 1, costAccountId: 1021, quantity: 1, rate: 200 }],
        attachments: files,
      },
      DIMS,
    );
    // The form keeps the loaded files and sends their keys on save (useFormAttachments.keys()).
    const keys = (d.attachments ?? []).map((f) => f.key);
    const bill = billBody(
      {
        vendorId: '7',
        billDate: '2026-12-01',
        dueDate: '2026-12-31',
        billNo: 'B-1',
        memo: 'changed memo',
        locationId: null,
        categoryLines: d.categoryLines,
        itemLines: d.itemLines,
        attachments: keys,
      },
      DIMS,
      true,
    );
    expect(bill.attachments).toEqual([{ key: 'org/receipt.pdf' }]);
    const exp = expenseBody(
      {
        payeeId: '7',
        paymentAccountId: '1000',
        paymentDate: '2026-12-01',
        refNo: '',
        memo: 'changed memo',
        locationId: null,
        lines: [{ entryId: '61', accountId: '1021', description: '', amount: 500, classId: null }],
        attachments: keys,
      },
      DIMS,
      true,
    );
    expect(exp.attachments).toEqual([{ key: 'org/receipt.pdf' }]);
  });

  it('pays bills and applies vendor credits in one atomic call, one payment per vendor', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/pay-bills'
        ? { status: 201, body: { bill_payment_ids: [9, 10], vendor_credit_ids: [4] } }
        : undefined,
    );
    const r = await engineSource.payBills({
      paymentAccountId: '1000',
      paymentDate: '2026-12-12',
      payments: [
        { billId: '1', vendorId: '7', amount: 5_000 },
        { billId: '2', vendorId: '8', amount: 2_550 },
        { billId: '3', vendorId: '7', amount: 1 },
        { billId: '5', vendorId: '9', amount: 0 },
      ],
      vendorCredits: [{ vendorCreditId: '4', entries: [{ billId: '5', amount: 1_234 }] }],
      idempotencyKey: 'k-1',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toEqual({
      payments: [
        {
          vendorId: 7,
          paymentAccountId: 1000,
          paymentDate: '2026-12-12',
          amount: 50.01,
          entries: [
            { billId: 1, paymentAmount: 50 },
            { billId: 3, paymentAmount: 0.01 },
          ],
        },
        {
          vendorId: 8,
          paymentAccountId: 1000,
          paymentDate: '2026-12-12',
          amount: 25.5,
          entries: [{ billId: 2, paymentAmount: 25.5 }],
        },
      ],
      vendorCredits: [{ vendorCreditId: 4, entries: [{ billId: 5, amount: 12.34 }] }],
    });
    expect(r).toEqual({
      paid: [
        { vendorId: '7', paymentId: '9', amount: 5_001 },
        { vendorId: '8', paymentId: '10', amount: 2_550 },
      ],
      failed: null,
    });
  });

  it('sends the Save click’s idempotency key and throws when the engine refuses (nothing is paid)', async () => {
    let headers: Headers | null = null;
    stubEngine((req) => {
      headers = req.headers;
      return { status: 409, body: { errors: [{ type: 'BILL_EXCEEDS_DUE', message: 'Too much.' }] } };
    });
    await expect(
      engineSource.payBills({
        paymentAccountId: '1',
        paymentDate: '2026-12-12',
        payments: [{ billId: '1', vendorId: 'a', amount: 1 }],
        idempotencyKey: 'click-1',
      }),
    ).rejects.toThrow();
    expect(headers!.get('Idempotency-Key')).toBe('click-1');
  });

  it('lists open bills from /api/bills (the /due route is shadowed upstream)', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'GET /api/bills'
        ? {
            body: {
              data: [
                {
                  id: 1,
                  bill_number: 'B-1',
                  vendor_id: 7,
                  bill_date: '2026-12-01',
                  due_date: '2026-12-31',
                  total: 100,
                  due_amount: 60,
                  is_open: true,
                  vendor: { display_name: 'Harbor Paper' },
                },
                { id: 2, vendor_id: 7, bill_date: '2026-12-01', total: 50, due_amount: 0, is_open: true },
                { id: 3, vendor_id: 7, bill_date: '2026-12-01', total: 50, due_amount: 50, is_open: false },
              ],
            },
          }
        : undefined,
    );
    const open = await engineSource.openBills();
    expect(open.map((b) => [b.id, b.balance, b.vendorName])).toEqual([['1', 6_000, 'Harbor Paper']]);
    expect(calls[0]!.search).toContain('page_size=1000');
  });

  it('merges active and inactive accounts from flat lists and maps balances', async () => {
    stubEngine((req) => {
      const url = new URL(req.url);
      if (url.pathname !== '/api/accounts') return undefined;
      expect(url.searchParams.get('structure')).toBe('flat');
      return url.searchParams.get('only_inactive')
        ? {
            body: {
              accounts: [
                { id: 1034, name: 'Vehicle', account_type: 'expense', active: 1, amount: null },
                { id: 1035, name: 'Fuel', account_type: 'expense', active: 0, parent_account_id: 1034 },
              ],
            },
          }
        : {
            body: {
              accounts: [
                {
                  id: 1000,
                  name: 'Bank Account',
                  code: '10001',
                  account_type: 'bank',
                  active: 1,
                  amount: -52.345,
                  is_balance_sheet_account: true,
                  predefined: 1,
                  detail_type: 'checking',
                },
                { id: 1034, name: 'Vehicle', account_type: 'expense', active: 1, amount: 12.5 },
              ],
            },
          };
    });
    const rows = await listAccounts();
    expect(rows.map((a) => [a.id, a.active, a.balance])).toEqual([
      ['1000', true, -5235],
      ['1034', true, 1250],
      ['1035', false, null],
    ]);
    expect(rows[0]).toMatchObject({
      code: '10001',
      detailType: 'checking',
      balanceSheet: true,
      system: true,
    });
    expect(rows[2]!.parentId).toBe('1034');
  });

  it('A3 detail types: catalogue when installed, null on 404 (and then never sends detailType)', async () => {
    let installed = true;
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/account-detail-types')
        return installed
          ? {
              body: {
                groups: [],
                detail_types: [
                  {
                    key: 'savings',
                    label: 'Savings',
                    description: 'x',
                    account_types: ['bank'],
                    is_default_for: [],
                  },
                ],
              },
            }
          : undefined;
      if (p === 'POST /api/accounts') return { status: 201, body: { id: 5 } };
      return undefined;
    });
    expect(await listDetailTypes()).toEqual([
      { key: 'savings', label: 'Savings', description: 'x', accountTypes: ['bank'], isDefaultFor: [] },
    ]);
    const input = {
      name: ' Reserve ',
      code: '',
      accountType: 'bank',
      detailType: 'savings',
      parentId: '1000',
      description: '',
    };
    await saveAccount(null, input);
    expect(calls.at(-1)!.body).toEqual({
      name: 'Reserve',
      accountType: 'bank',
      description: '',
      parentAccountId: 1000,
      detailType: 'savings',
    });

    resetDetailTypes();
    installed = false;
    expect(await listDetailTypes()).toBeNull();
    await saveAccount(null, input);
    expect(calls.at(-1)!.body).not.toHaveProperty('detailType');
  });

  it('account body sends the number only when given and clears the parent with null', () => {
    expect(
      accountBody(
        {
          name: 'Fuel',
          code: '6110',
          accountType: 'expense',
          detailType: null,
          parentId: null,
          description: ' d ',
        },
        { detailTypes: true },
      ),
    ).toEqual({
      name: 'Fuel',
      code: '6110',
      accountType: 'expense',
      description: 'd',
      parentAccountId: null,
      detailType: null,
    });
    // On edit a blank number is sent as null (an omitted code keeps the old number).
    expect(
      accountBody(
        { name: 'Fuel', code: '', accountType: 'expense', detailType: null, parentId: null, description: '' },
        { detailTypes: false, editing: true },
      ),
    ).toMatchObject({ code: null });
  });

  it('A2 dimensions: off on 404 (cached), options and category ids when on', async () => {
    let on = false;
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (!on) return undefined;
      if (p === 'GET /api/ob/dimensions/settings')
        return {
          body: {
            track_classes: true,
            track_locations: true,
            class_assignment: 'per_transaction',
            location_label: 'Department',
            class_category_id: 11,
            location_category_id: 12,
          },
        };
      if (p === 'GET /api/ob/classes')
        return {
          body: [
            { id: 21, name: 'Events', active: 1 },
            { id: 22, name: 'Old', active: 0 },
          ],
        };
      if (p === 'GET /api/ob/locations') return { body: [{ id: 31, name: 'North' }] };
      return undefined;
    });
    expect(await dimensions()).toEqual(NO_DIMENSIONS);
    expect(await dimensions()).toEqual(NO_DIMENSIONS);
    expect(calls).toHaveLength(1);

    resetDimensions();
    on = true;
    const d = await dimensions();
    expect(d.classes).toEqual({
      enabled: true,
      categoryId: '11',
      perTransaction: true,
      options: [{ id: '21', name: 'Events' }],
    });
    expect(d.locations).toEqual({
      enabled: true,
      categoryId: '12',
      label: 'Department',
      options: [{ id: '31', name: 'North' }],
    });
  });

  it('tag helpers only use enabled dimensions', () => {
    expect(trackingFor(NO_DIMENSIONS, '1', '2')).toBeUndefined();
    expect(tagsFrom(DIMS, [{ categoryId: 12, optionId: 31 }])).toEqual({ classId: null, locationId: '31' });
  });
});
