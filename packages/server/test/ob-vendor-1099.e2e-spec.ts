import request = require('supertest');
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

/**
 * Evenbooks M7-3a: vendor 1099 profile, account-to-box map and the cash-basis
 * 1099 reports. See docs/evenbooks/design/m7-po-1099-mileage.md.
 */
const call = (method: 'get' | 'post' | 'put', url: string, body?: object) => {
  const r = request(app.getHttpServer())
    [method](url)
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);
  return body ? r.send(body) : r;
};

const TEST_KEY = 'e2e-tax-id-key-0123456789abcdefghij';
const stamp = `${Date.now()}`.slice(-6);
const cents = (n: number) => Math.round(n * 100);
const idOf = (body: any) => body?.id ?? body?.data?.id;

let bankId: number;
let laborId: number;
let rentId: number;
let cardId: number;
let vendorId: number;
let smallVendorId: number;
let untrackedId: number;
let bill1: number;
let thirdsPayment: number;
let voidedPayment: number;
let cardExpense: number;

const account = async (name: string, accountType: string) => {
  const res = await call('post', '/accounts', {
    name: `${name} ${stamp}`,
    accountType,
  });
  expect([200, 201]).toContain(res.status);
  return idOf(res.body);
};

const vendor = async (name: string) => {
  const res = await call('post', '/vendors', {
    displayName: `${name} ${stamp}`,
    currencyCode: 'USD',
  });
  expect([200, 201]).toContain(res.status);
  return idOf(res.body);
};

const bill = async (no: string, day: string, lines: [number, number][]) => {
  const res = await call('post', '/bills', {
    vendorId,
    billNumber: `${no}-${stamp}`,
    billDate: day,
    dueDate: day,
    exchangeRate: 1,
    open: true,
    entries: lines.map(([costAccountId, rate], i) => ({
      index: i + 1,
      costAccountId,
      description: `${no} line ${i + 1}`,
      quantity: 1,
      rate,
    })),
  });
  expect([200, 201]).toContain(res.status);
  return idOf(res.body);
};

const pay = async (no: string, day: string, billId: number, amount: number) => {
  const res = await call('post', '/bill-payments', {
    vendorId,
    paymentAccountId: bankId,
    paymentDate: day,
    paymentNumber: `${no}-${stamp}`,
    exchangeRate: 1,
    entries: [{ billId, paymentAmount: amount }],
  });
  expect([200, 201]).toContain(res.status);
  return idOf(res.body);
};

const expense = async (
  no: string,
  day: string,
  payeeId: number,
  accountId: number,
  paymentAccountId: number,
  amount: number,
) => {
  const res = await call('post', '/expenses', {
    referenceNo: `${no}-${stamp}`,
    paymentDate: day,
    paymentAccountId,
    payeeId,
    publish: true,
    categories: [{ index: 1, expenseAccountId: accountId, amount }],
  });
  expect([200, 201]).toContain(res.status);
  return idOf(res.body);
};

describe('Evenbooks M7-3a 1099 tracking (e2e)', () => {
  const keyBefore = process.env.TAX_ID_ENCRYPTION_KEY;

  beforeAll(async () => {
    await call('put', '/transactions-locking/cancel-lock', {
      reason: 'Cancel lock for e2e test',
    });
    const accounts = await call('get', '/accounts?structure=flat');
    const list = accounts.body.accounts ?? accounts.body.data ?? [];
    bankId = list.find((a: any) => a.account_type === 'bank').id;
    laborId = await account('Contract labor', 'expense');
    rentId = await account('Office rent', 'expense');
    cardId = await account('Company card', 'credit-card');
    vendorId = await vendor('Fieldwork Contracting');
    smallVendorId = await vendor('Small Jobs Helper');
    untrackedId = await vendor('Untracked Supplies');
  });

  afterAll(() => {
    if (keyBefore === undefined) delete process.env.TAX_ID_ENCRYPTION_KEY;
    else process.env.TAX_ID_ENCRYPTION_KEY = keyBefore;
  });

  it('refuses a tax ID without the encryption key but still saves the flag', async () => {
    delete process.env.TAX_ID_ENCRYPTION_KEY;
    const refused = await call('put', `/ob/vendors/${vendorId}/tax-profile`, {
      track_1099: true,
      tax_id_type: 'ein',
      tax_id: '12-3456789',
    });
    expect(refused.status).toBe(422);
    expect(refused.body.errors[0].type).toBe('TAX_ID_ENCRYPTION_UNAVAILABLE');
    const after = await call('get', `/ob/vendors/${vendorId}/tax-profile`);
    expect(after.body.has_tax_id).toBe(false);

    const flag = await call('put', `/ob/vendors/${vendorId}/tax-profile`, {
      track_1099: true,
    });
    expect(flag.status).toBe(200);
    expect(flag.body.track_1099).toBe(true);
    expect(flag.body.encryption_available).toBe(false);
  });

  it('stores the tax ID encrypted and only ever returns it masked', async () => {
    process.env.TAX_ID_ENCRYPTION_KEY = TEST_KEY;
    const bad = await call('put', `/ob/vendors/${vendorId}/tax-profile`, {
      track_1099: true,
      tax_id: '1234',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].type).toBe('TAX_ID_INVALID');

    const res = await call('put', `/ob/vendors/${vendorId}/tax-profile`, {
      track_1099: true,
      tax_id_type: 'ein',
      tax_id: '12-3456789',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      track_1099: true,
      tax_id_type: 'ein',
      tax_id_masked: '**-***6789',
      has_tax_id: true,
    });
    const get = await call('get', `/ob/vendors/${vendorId}/tax-profile`);
    expect(JSON.stringify(get.body)).not.toContain('3456789');

    await call('put', `/ob/vendors/${smallVendorId}/tax-profile`, {
      track_1099: true,
    });
  });

  it('answers VENDOR_NOT_FOUND for an unknown vendor', async () => {
    const res = await call('get', '/ob/vendors/999999/tax-profile');
    expect(res.status).toBe(404);
    expect(res.body.errors[0].type).toBe('VENDOR_NOT_FOUND');
  });

  it('validates and saves the account-to-box map', async () => {
    const bank = await call('put', '/ob/1099/account-boxes', {
      mappings: [{ account_id: bankId, box: 'NEC-1' }],
    });
    expect(bank.status).toBe(400);
    expect(bank.body.errors[0].type).toBe('ACCOUNT_NOT_EXPENSE_TYPE');
    const box = await call('put', '/ob/1099/account-boxes', {
      mappings: [{ account_id: laborId, box: 'MISC-4' }],
    });
    expect(box.body.errors[0].type).toBe('BOX_UNKNOWN');

    const ok = await call('put', '/ob/1099/account-boxes', {
      mappings: [
        { account_id: laborId, box: 'NEC-1' },
        { account_id: rentId, box: 'MISC-1' },
      ],
    });
    expect(ok.status).toBe(200);
    expect(ok.body.mappings).toHaveLength(2);
  });

  it('lists the boxes with the threshold of the year', async () => {
    const y25 = await call('get', '/ob/1099/boxes?year=2025');
    const y26 = await call('get', '/ob/1099/boxes?year=2026');
    const nec = (b: any) => b.boxes.find((x: any) => x.code === 'NEC-1');
    expect(nec(y25.body).threshold).toBe(600);
    expect(nec(y26.body).threshold).toBe(2000);
    const bad = await call('get', '/ob/1099/boxes?year=abc');
    expect(bad.body.errors[0].type).toBe('YEAR_INVALID');
  });

  it('reports paid amounts: worked example, thirds, card and void exclusions', async () => {
    bill1 = await bill('B1', '2025-11-15', [
      [laborId, 600],
      [rentId, 400],
    ]);
    await pay('P1', '2026-01-10', bill1, 500);
    const bill2 = await bill('B2', '2026-02-01', [
      [laborId, 50],
      [laborId, 50],
      [rentId, 50],
    ]);
    thirdsPayment = await pay('P2', '2026-02-05', bill2, 100);
    await expense('CHK1', '2026-03-01', vendorId, laborId, bankId, 2000);
    cardExpense = await expense(
      'CARD1',
      '2026-04-01',
      vendorId,
      laborId,
      cardId,
      900,
    );
    voidedPayment = await pay('P3', '2026-05-01', bill1, 250);
    const voided = await call('post', `/bill-payments/${voidedPayment}/void`, {
      reason: 'e2e',
    });
    expect(voided.status).toBe(200);
    await expense('U1', '2026-06-01', untrackedId, laborId, bankId, 700);
    await expense('S1', '2026-06-02', smallVendorId, laborId, bankId, 1500);

    const summary = await call(
      'get',
      '/ob/reports/1099-summary?year=2026&include=all',
    );
    expect(summary.status).toBe(200);
    const v = summary.body.vendors.find((x: any) => x.vendor_id === vendorId);
    expect(cents(v.boxes['NEC-1'])).toBe(30000 + 3334 + 3333 + 200000);
    expect(cents(v.boxes['MISC-1'])).toBe(20000 + 3333);
    expect(v.tax_id_masked).toBe('**-***6789');
    expect(
      summary.body.vendors.some((x: any) => x.vendor_id === untrackedId),
    ).toBe(false);

    const detail = await call('get', '/ob/reports/1099-detail?year=2026');
    expect(detail.status).toBe(200);
    const thirds = detail.body.rows
      .filter(
        (r: any) =>
          r.document_type === 'bill_payment' && r.document_id === thirdsPayment,
      )
      .map((r: any) => cents(r.amount))
      .sort();
    expect(thirds).toEqual([3333, 3333, 3334]);
    for (const c of detail.body.allocation_checks) {
      expect(cents(c.allocated_total)).toBe(cents(c.payment_amount));
    }
    expect(detail.body.excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          document_type: 'expense',
          document_id: cardExpense,
          reason: 'credit_card',
        }),
        expect.objectContaining({
          document_type: 'bill_payment',
          document_id: voidedPayment,
          reason: 'voided',
        }),
      ]),
    );
    const all = [...detail.body.rows, ...detail.body.excluded];
    expect(all.some((r: any) => r.vendor_id === untrackedId)).toBe(false);

    for (const s of summary.body.vendors) {
      const rows = detail.body.rows.filter(
        (r: any) => r.vendor_id === s.vendor_id,
      );
      const sum = rows.reduce((t: number, r: any) => t + cents(r.amount), 0);
      expect(cents(s.total)).toBe(sum);
    }

    const above = await call(
      'get',
      '/ob/reports/1099-summary?year=2026&include=above_threshold',
    );
    const ids = above.body.vendors.map((x: any) => x.vendor_id);
    expect(ids).toContain(vendorId);
    expect(ids).not.toContain(smallVendorId);
  });

  it('exports CSV (masked by default, full IDs for an admin) and audit-logs it', async () => {
    const masked = await call(
      'get',
      '/ob/reports/1099-summary/export?year=2026&include=all',
    );
    expect(masked.status).toBe(200);
    expect(masked.headers['content-type']).toContain('text/csv');
    expect(masked.text).toContain('**-***6789');
    expect(masked.text).not.toContain('3456789');

    const full = await call(
      'get',
      '/ob/reports/1099-summary/export?year=2026&include=all&full_tax_ids=true',
    );
    expect(full.status).toBe(200);
    expect(full.text).toContain('12-3456789');

    const logs = await call(
      'get',
      '/audit-logs?subject=Vendor&page=1&page_size=50',
    );
    const actions = JSON.stringify(logs.body);
    expect(actions).toMatch(
      /1099 summary exported with full tax IDs|vendor_1099_exported_full_tax_ids/,
    );
  });
});
