import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import type { Dimensions, ItemInput } from '../types';
import { resetDimensions } from './dimensions';
import { engineSource } from './index';
import { itemBody, mapItemRow } from './items';
import { journalBody, mapJournalDetail, nextNumberFrom } from './journals';
import { mapPreferences, preferencesBody } from './settings';
import { vendorBody } from './vendors';

const DIMS: Dimensions = {
  classes: { enabled: true, categoryId: '11', perTransaction: false, options: [] },
  locations: { enabled: true, categoryId: '12', label: 'Location', options: [] },
};
const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

const service: ItemInput = {
  name: ' Design hour ',
  sku: 'DS-1',
  type: 'service',
  sellable: true,
  salesDescription: 'Design work',
  salesPrice: 8550,
  incomeAccountId: '1026',
  salesTaxRateId: null,
  purchasable: false,
  purchaseDescription: 'ignored',
  cost: 100,
  expenseAccountId: '1020',
  inventoryAccountId: null,
  reorderPoint: null,
};

describe('slice 3 engine mappers', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
    resetDimensions();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('item body sends only the sides that are on (CommandItemDto)', () => {
    expect(itemBody(service)).toEqual({
      name: 'Design hour',
      type: 'service',
      code: 'DS-1',
      sellable: true,
      purchasable: false,
      sellPrice: 85.5,
      sellAccountId: 1026,
      sellDescription: 'Design work',
      sellTaxRateId: null,
    });
    const inv = itemBody({
      ...service,
      type: 'inventory',
      purchasable: true,
      salesTaxRateId: '3',
      inventoryAccountId: '1007',
      expenseAccountId: '1019',
      reorderPoint: 5,
    });
    expect(inv).toMatchObject({
      type: 'inventory',
      sellTaxRateId: 3,
      costPrice: 1,
      costAccountId: 1019,
      purchaseDescription: 'ignored',
      inventoryAccountId: 1007,
      reorderPoint: 5,
    });
  });

  it('maps item rows: cents, taxable, inventory-only fields', () => {
    const item = mapItemRow({
      id: 7,
      name: 'Widget',
      type: 'non-inventory',
      code: null,
      active: 0,
      sellable: 1,
      sellPrice: 10.125,
      sellTaxRateId: 2,
      purchasable: 0,
      inventoryAccountId: 1007,
      quantityOnHand: 3,
    });
    expect(item).toMatchObject({
      id: '7',
      sku: '',
      active: false,
      salesPrice: 1013,
      // Full precision for time rates: the engine keeps 3 decimals.
      salesPriceMills: 10_125,
      salesTaxRateId: '2',
      cost: null,
      inventoryAccountId: null,
      qtyOnHand: null,
    });
    expect(mapItemRow({ id: 8, name: 'No price', sellPrice: null }).salesPriceMills).toBeNull();
  });

  it('lists active and inactive items from two calls', async () => {
    const calls = stubEngine((req) => {
      const url = new URL(req.url);
      if (pathOf(req) !== 'GET /api/items') return undefined;
      return url.searchParams.get('inactive_mode')
        ? { body: { data: [{ id: 2, name: 'Alpha', active: 0 }] } }
        : { body: { data: [{ id: 1, name: 'Beta', active: 1 }] } };
    });
    const items = await engineSource.items();
    expect(items.map((i) => [i.name, i.active])).toEqual([
      ['Alpha', false],
      ['Beta', true],
    ]);
    expect(calls).toHaveLength(2);
  });

  it('inactivates items and vendors with PATCH', async () => {
    const calls = stubEngine(() => ({ body: {} }));
    await engineSource.setItemActive('5', false);
    await engineSource.setVendorActive('9', true);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'PATCH /api/items/5/inactivate',
      'PATCH /api/contacts/9/activate',
    ]);
  });

  it('vendor body: contact block, account no. as code, opening balance on create only', () => {
    const input = {
      salutation: '',
      firstName: 'Ana',
      lastName: 'Ruiz',
      company: 'Pine Ridge Supply LLC',
      displayName: ' Pine Ridge Supply ',
      email: '',
      phone: '555-0100',
      mobile: '',
      website: '',
      note: 'n',
      accountNo: ' A-77 ',
      currency: 'USD',
      billing: { line1: '1 Main', city: 'Springfield' },
      openingBalance: 10050,
      openingBalanceAt: '2026-12-01',
    };
    expect(vendorBody(input, true)).toMatchObject({
      displayName: 'Pine Ridge Supply',
      companyName: 'Pine Ridge Supply LLC',
      email: null,
      workPhone: '555-0100',
      code: 'A-77',
      billingAddress1: '1 Main',
      billingAddressCity: 'Springfield',
      currencyCode: 'USD',
      openingBalance: 100.5,
      openingBalanceAt: '2026-12-01',
    });
    const edit = vendorBody(input, false);
    expect(edit).not.toHaveProperty('openingBalance');
    expect(edit).not.toHaveProperty('currencyCode');
  });

  it('journal body: debit or credit per line, contact, tags, journal no. always sent', () => {
    expect(
      journalBody(
        {
          date: '2026-12-13',
          journalNo: ' 7 ',
          memo: ' Accrual ',
          locationId: '31',
          lines: [
            {
              accountId: '1020',
              debit: 25000,
              credit: 0,
              description: 'Rent',
              contactId: null,
              classId: '21',
            },
            { accountId: '1008', debit: 0, credit: 25000, description: '', contactId: '4', classId: null },
          ],
        },
        DIMS,
      ),
    ).toEqual({
      date: '2026-12-13',
      journalNumber: '7',
      description: 'Accrual',
      publish: true,
      entries: [
        {
          index: 1,
          accountId: 1020,
          debit: 250,
          note: 'Rent',
          trackingCategories: [
            { categoryId: 11, optionId: 21 },
            { categoryId: 12, optionId: 31 },
          ],
        },
        {
          index: 2,
          accountId: 1008,
          credit: 250,
          note: undefined,
          contactId: 4,
          trackingCategories: [{ categoryId: 12, optionId: 31 }],
        },
      ],
    });
  });

  it('maps a saved journal back to lines with location and class', () => {
    const d = mapJournalDetail(
      {
        id: 1000,
        journalNumber: '1',
        date: '2026-12-13',
        description: 'Adj',
        amount: 50,
        entries: [
          {
            index: 2,
            accountId: 1000,
            credit: 50,
            debit: null,
            trackingCategories: [{ categoryId: 12, optionId: 31 }],
          },
          {
            index: 1,
            accountId: 1020,
            debit: 50,
            note: 'x',
            contactId: null,
            trackingCategories: [
              { categoryId: 11, optionId: 21 },
              { categoryId: 12, optionId: 31 },
            ],
          },
        ],
      },
      DIMS,
    );
    expect(d.total).toBe(5000);
    expect(d.locationId).toBe('31');
    expect(d.lines).toEqual([
      { accountId: '1020', debit: 5000, credit: 0, description: 'x', contactId: null, classId: '21' },
      { accountId: '1000', debit: 0, credit: 5000, description: '', contactId: null, classId: null },
    ]);
  });

  it('suggests the next journal no. from the highest numeric one', () => {
    expect(nextNumberFrom([])).toBe('1');
    expect(nextNumberFrom(['1', '9', 'J-12', ' 10 '])).toBe('11');
  });

  it('PUT journal returns the id it edited (the engine wraps the response)', async () => {
    stubEngine((req) => {
      if (pathOf(req) === 'GET /api/ob/dimensions/settings') return { status: 404, body: {} };
      if (pathOf(req) === 'PUT /api/manual-journals/1000')
        return { body: { manual_journal: { id: 1000 }, old_manual_journal: {} } };
      return undefined;
    });
    const saved = await engineSource.saveJournal('1000', {
      date: '2026-12-13',
      journalNo: '1',
      memo: '',
      locationId: null,
      lines: [
        { accountId: '1', debit: 100, credit: 0, description: '', contactId: null, classId: null },
        { accountId: '2', debit: 0, credit: 100, description: '', contactId: null, classId: null },
      ],
    });
    expect(saved).toEqual({ id: '1000', journalNo: '1' });
  });

  it('preferences map from /api/settings rows and save only the changed keys', () => {
    const p = mapPreferences([
      { group: 'organization', key: 'accounting_basis', value: 'cash' },
      { group: 'sales_invoices', key: 'auto_increment', value: false },
      { group: 'sales_invoices', key: 'number_prefix', value: 'INV-' },
      { group: 'sales_invoices', key: 'next_number', value: '00001' },
      { group: 'expenses', key: 'preferred_payment_account', value: 1000 },
    ]);
    expect(p).toEqual({
      accountingBasis: 'cash',
      invoiceAutoNumber: false,
      invoicePrefix: 'INV-',
      invoiceNextNumber: '00001',
      invoiceMessage: '',
      invoiceTermsAndConditions: '',
      // G39: missing auto_increment reads as off, as the engine reads it (AutoIncrementOrders.service.ts).
      estimateAutoNumber: false,
      estimatePrefix: '',
      estimateNextNumber: '',
      estimateMessage: '',
      estimateTermsAndConditions: '',
      receiptAutoNumber: false,
      receiptPrefix: '',
      receiptNextNumber: '',
      receiptMessage: '',
      receiptTermsAndConditions: '',
      creditMemoAutoNumber: false,
      creditMemoPrefix: '',
      creditMemoNextNumber: '',
      creditMemoMessage: '',
      creditMemoTermsAndConditions: '',
      expensePaymentAccountId: '1000',
      billPaymentAccountId: null,
      // Engine defaults: numbers optional, unique when given.
      accountNumbersRequired: false,
      accountNumbersUnique: true,
      itemIncomeAccountId: null,
      itemCostAccountId: null,
      itemInventoryAccountId: null,
    });
    expect(
      mapPreferences([
        { group: 'accounts', key: 'account_code_required', value: '1' },
        { group: 'accounts', key: 'account_code_unique', value: false },
      ]),
    ).toMatchObject({ accountNumbersRequired: true, accountNumbersUnique: false });
    expect(preferencesBody({ accountNumbersRequired: true, accountNumbersUnique: true })).toEqual({
      options: [
        { group: 'accounts', key: 'account_code_required', value: true },
        { group: 'accounts', key: 'account_code_unique', value: true },
      ],
    });
    expect(preferencesBody({ billPaymentAccountId: '1001', invoiceMessage: 'Thanks' })).toEqual({
      options: [
        { group: 'bill_payments', key: 'withdrawal_account', value: 1001 },
        { group: 'sales_invoices', key: 'customer_notes', value: 'Thanks' },
      ],
    });
  });

  it('G39: item default accounts read and save the engine items group, ids as numbers', () => {
    expect(
      mapPreferences([
        { group: 'items', key: 'preferred_sell_account', value: 4001 },
        { group: 'items', key: 'preferred_cost_account', value: '5001' },
        { group: 'items', key: 'preferred_inventory_account', value: null },
      ]),
    ).toMatchObject({ itemIncomeAccountId: '4001', itemCostAccountId: '5001', itemInventoryAccountId: null });
    expect(preferencesBody({ itemIncomeAccountId: '4002', itemInventoryAccountId: null })).toEqual({
      options: [
        { group: 'items', key: 'preferred_sell_account', value: 4002 },
        { group: 'items', key: 'preferred_inventory_account', value: null },
      ],
    });
  });

  it('G39: estimates, sales receipts and credit memos read and save their own engine groups', () => {
    const p = mapPreferences([
      { group: 'sales_estimates', key: 'auto_increment', value: true },
      { group: 'sales_estimates', key: 'number_prefix', value: 'EST-' },
      { group: 'sales_estimates', key: 'next_number', value: '00007' },
      { group: 'sales_estimates', key: 'customer_notes', value: 'Valid for 30 days.' },
      { group: 'sales_estimates', key: 'terms_conditions', value: 'Prices exclude delivery.' },
      { group: 'sales_receipts', key: 'auto_increment', value: '0' },
      { group: 'sales_receipts', key: 'receipt_message', value: 'Paid in full.' },
      { group: 'credit_note', key: 'auto_increment', value: 1 },
      { group: 'credit_note', key: 'number_prefix', value: 'CN-' },
      { group: 'credit_note', key: 'next_number', value: '00002' },
      { group: 'credit_note', key: 'customer_notes', value: 'Credit for returned goods.' },
    ]);
    expect(p).toMatchObject({
      estimateAutoNumber: true,
      estimatePrefix: 'EST-',
      estimateNextNumber: '00007',
      estimateMessage: 'Valid for 30 days.',
      estimateTermsAndConditions: 'Prices exclude delivery.',
      receiptAutoNumber: false,
      receiptMessage: 'Paid in full.',
      creditMemoAutoNumber: true,
      creditMemoPrefix: 'CN-',
      creditMemoNextNumber: '00002',
      creditMemoMessage: 'Credit for returned goods.',
    });
    expect(
      preferencesBody({
        estimatePrefix: 'Q-',
        receiptMessage: 'Thanks',
        receiptAutoNumber: false,
        creditMemoTermsAndConditions: 'No cash value.',
      }),
    ).toEqual({
      options: [
        { group: 'sales_estimates', key: 'number_prefix', value: 'Q-' },
        { group: 'sales_receipts', key: 'receipt_message', value: 'Thanks' },
        { group: 'sales_receipts', key: 'auto_increment', value: false },
        { group: 'credit_note', key: 'terms_conditions', value: 'No cash value.' },
      ],
    });
  });

  it('preferred invoice terms: PUTs the whole term with isDefault', async () => {
    const calls = stubEngine((req) => {
      if (pathOf(req) === 'GET /api/ob/payment-terms')
        return {
          body: [
            { id: 2, name: 'Net 15', type: 'days', due_days: 15, active: 1, is_default: 1 },
            { id: 3, name: 'Net 30', type: 'days', due_days: 30, active: 1, is_default: 0 },
          ],
        };
      if (req.method === 'PUT') return { body: {} };
      return undefined;
    });
    await engineSource.setDefaultTerm('3');
    await engineSource.setDefaultTerm(null);
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => [c.path, c.body])).toEqual([
      [
        '/api/ob/payment-terms/3',
        { name: 'Net 30', type: 'days', dueDays: 30, active: true, isDefault: true },
      ],
      [
        '/api/ob/payment-terms/2',
        { name: 'Net 15', type: 'days', dueDays: 15, active: true, isDefault: false },
      ],
    ]);
  });

  it('A2 settings: null when not installed, otherwise mapped', async () => {
    stubEngine(() => ({ status: 404, body: {} }));
    expect(await engineSource.dimensionSettings()).toBeNull();
    vi.unstubAllGlobals();
    stubEngine(() => ({
      body: {
        track_classes: true,
        track_locations: false,
        class_assignment: 'per_transaction',
        location_label: 'Store',
      },
    }));
    expect(await engineSource.dimensionSettings()).toEqual({
      trackClasses: true,
      classPerTransaction: true,
      trackLocations: false,
      locationLabel: 'Store',
    });
  });
});
