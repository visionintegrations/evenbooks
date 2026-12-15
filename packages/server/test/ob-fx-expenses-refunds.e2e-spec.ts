import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createVendor,
  enableMultiCurrency,
  fetchLegs,
  getBaseCurrency,
  GLTestLeg,
} from './_utils/gl';

/**
 * Evenbooks M8-FX fx-3b: expenses / checks and refund receipts in a foreign
 * currency. The rate defaults from the stored rates, the payment / refund
 * account must be home or the document currency, and the ledger carries
 * home amounts (round(foreign x rate)) that balance. Dates stay in 2032 and
 * every assertion is on this spec's own documents.
 */
const api = () => request(app.getHttpServer());
const RATE = '1.123456789';
const DAY = '2032-03-10';
const HOME_BANK = 1000;
const EXPENSE_ACCOUNT = 1021;

const body = (res: request.Response) => res.body?.data ?? res.body;
/** Status check that shows the response body when it fails. */
const status = (code: number) => (res: request.Response) => {
  if (res.status !== code) {
    throw new Error(
      `expected ${code}, got ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
};
const errorOf = (res: request.Response) => res.body?.errors?.[0];
const cents = (v: number) => Math.round(v * 100);
const legCents = (legs: GLTestLeg[], accountId: number) =>
  legs
    .filter((l) => l.accountId === accountId)
    .reduce((s, l) => s + cents(l.debit.amount) - cents(l.credit.amount), 0);
const totalCents = (legs: GLTestLeg[]) =>
  legs.reduce((s, l) => s + cents(l.debit.amount) - cents(l.credit.amount), 0);

/** Real ISO 4217 codes (the expense DTO validates them); none is the test company's home. */
const ISO_CODES = faker.helpers.shuffle([
  'CHF',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'CZK',
  'HUF',
  'NZD',
  'SGD',
  'ZAR',
  'MXN',
  'BRL',
  'INR',
  'THB',
  'ILS',
  'KRW',
  'TRY',
  'PHP',
  'MYR',
  'IDR',
  'CLP',
  'COP',
  'PEN',
  'ARS',
  'EGP',
  'MAD',
  'KES',
  'NGN',
  'PKR',
  'VND',
]);

/** Adds the currency to the shared test company unless it is there already. */
const ensureCurrency = async (code: string) => {
  const res = await api()
    .post('/currencies')
    .set(authHeaders())
    .send({
      currencyName: `FX3b ${code}`,
      currencyCode: code,
      currencySign: code,
    });
  if (res.status !== 201 && errorOf(res)?.type !== 'CURRENCY_CODE_EXISTS') {
    throw new Error(
      `currency ${code}: ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
};

/**
 * Picks currencies the shared company has not used in this spec's band:
 * `fc` gets RATE stored on 2032-03-01 (a code whose rate is taken is skipped),
 * `other` has no rate on or before DAY.
 */
const pickCurrencies = async (home: string) => {
  let fc: string | null = null;
  let other: string | null = null;
  for (const code of ISO_CODES.filter((c) => c !== home)) {
    if (fc && other) break;
    await ensureCurrency(code);
    if (!fc) {
      const res = await api()
        .post('/ob/fx/rates')
        .set(authHeaders())
        .send({ currencyCode: code, date: '2032-03-01', rate: RATE });
      if (res.status === 201) {
        fc = code;
        continue;
      }
    }
    if (!other) {
      const res = await api()
        .get('/ob/fx/rates/resolve')
        .query({ currency_code: code, date: DAY })
        .set(authHeaders());
      if (errorOf(res)?.type === 'EXCHANGE_RATE_REQUIRED') other = code;
    }
  }
  if (!fc || !other) throw new Error('No free test currencies');
  return { fc, other };
};

/**
 * A foreign-currency account. Only cash, bank and credit card accounts can
 * carry a currency (upstream ACCOUNT_TYPE_NOT_SUPPORTS_MULTI_CURRENCY), so an
 * expense-type line account is always home: the "line account in another
 * currency" cases use a bank or credit card account as the line account.
 */
const createAccount = async (
  accountType: 'bank' | 'credit-card',
  currencyCode: string,
): Promise<number> =>
  (
    await api()
      .post('/accounts')
      .set(authHeaders())
      .send({
        name: `FX3b ${accountType} ${currencyCode} ${faker.string.alphanumeric(6)}`,
        accountType,
        code: faker.string.alphanumeric({ length: 6 }).toUpperCase(),
        currencyCode,
      })
      .expect(status(201))
  ).body.id;
const createBank = (currencyCode: string) =>
  createAccount('bank', currencyCode);

describe('M8-FX fx-3b expenses, checks and refund receipts (e2e)', () => {
  let home: string;
  let fc: string;
  let other: string;
  let fcBank: number;
  let otherBank: number;
  let otherCard: number;

  beforeAll(async () => {
    await cancelTransactionsLock();
    await enableMultiCurrency();
    home = await getBaseCurrency();
    ({ fc, other } = await pickCurrencies(home));
    fcBank = await createBank(fc);
    otherBank = await createBank(other);
    otherCard = await createAccount('credit-card', other);
  });

  const expense = (overrides: Record<string, unknown> = {}) => ({
    referenceNo: `FX3B-${faker.string.alphanumeric(8)}`,
    paymentDate: DAY,
    paymentAccountId: fcBank,
    publish: true,
    branchId: 1,
    categories: [
      { index: 1, expenseAccountId: EXPENSE_ACCOUNT, amount: 33.33 },
      { index: 2, expenseAccountId: EXPENSE_ACCOUNT, amount: 21.07 },
    ],
    ...overrides,
  });

  describe('expenses', () => {
    it('a foreign bank expense without a rate takes the stored rate and posts balanced home amounts', async () => {
      const created = await api()
        .post('/expenses')
        .set(authHeaders())
        .send(expense())
        .expect(status(201));
      const id = created.body.id;
      const saved = body(
        await api()
          .get(`/expenses/${id}`)
          .set(authHeaders())
          .expect(status(200)),
      );
      expect(saved.currency_code).toBe(fc);
      expect(Number(saved.exchange_rate)).toBeCloseTo(Number(RATE), 9);

      const legs = await fetchLegs('Expense', id);
      expect(totalCents(legs)).toBe(0);
      // round(54.40 x 1.123456789) = 61.12 leaves the foreign bank.
      expect(legCents(legs, fcBank)).toBe(-6112);
      expect(legCents(legs, EXPENSE_ACCOUNT)).toBe(6112);
    });

    it('an edit that keeps the date keeps the stored rate', async () => {
      const id = (
        await api()
          .post('/expenses')
          .set(authHeaders())
          .send(expense({ exchangeRate: 1.2 }))
          .expect(status(201))
      ).body.id;
      await api()
        .put(`/expenses/${id}`)
        .set(authHeaders())
        .send(expense())
        .expect(status(200));
      const saved = body(
        await api()
          .get(`/expenses/${id}`)
          .set(authHeaders())
          .expect(status(200)),
      );
      expect(Number(saved.exchange_rate)).toBe(1.2);
      const legs = await fetchLegs('Expense', id);
      expect(legCents(legs, fcBank)).toBe(-6528); // round(54.40 x 1.2)
      expect(totalCents(legs)).toBe(0);
    });

    it('a foreign vendor paid from the home bank makes a foreign expense', async () => {
      const vendor = await createVendor(fc);
      const id = (
        await api()
          .post('/expenses')
          .set(authHeaders())
          .send(expense({ paymentAccountId: HOME_BANK, payeeId: vendor }))
          .expect(status(201))
      ).body.id;
      const saved = body(
        await api()
          .get(`/expenses/${id}`)
          .set(authHeaders())
          .expect(status(200)),
      );
      expect(saved.currency_code).toBe(fc);
      const legs = await fetchLegs('Expense', id);
      expect(legCents(legs, HOME_BANK)).toBe(-6112);
      expect(totalCents(legs)).toBe(0);
    });

    it('refuses a payment account in another foreign currency', async () => {
      const res = await api()
        .post('/expenses')
        .set(authHeaders())
        .send(expense({ paymentAccountId: otherBank, currencyCode: fc }))
        .expect(status(400));
      expect(errorOf(res)).toMatchObject({ type: 'CURRENCY_MISMATCH' });
      expect(errorOf(res).payload?.field).toBe('payment_account_id');
    });

    it('refuses a line account in another foreign currency', async () => {
      const res = await api()
        .post('/expenses')
        .set(authHeaders())
        .send(
          expense({
            categories: [
              { index: 1, expenseAccountId: EXPENSE_ACCOUNT, amount: 10 },
              { index: 2, expenseAccountId: otherBank, amount: 5 },
            ],
          }),
        )
        .expect(status(400));
      expect(errorOf(res).type).toBe('CURRENCY_MISMATCH');
      expect(errorOf(res).payload?.field).toBe('categories');
    });

    it('refuses a foreign payment account on a home-currency expense', async () => {
      const res = await api()
        .post('/expenses')
        .set(authHeaders())
        .send(expense({ currencyCode: home }))
        .expect(status(400));
      expect(errorOf(res).type).toBe('CURRENCY_MISMATCH');
    });

    it('needs a rate when none is stored for the date', async () => {
      const res = await api()
        .post('/expenses')
        .set(authHeaders())
        .send(expense({ paymentAccountId: otherBank }))
        .expect(status(400));
      expect(errorOf(res).type).toBe('EXCHANGE_RATE_REQUIRED');
    });

    it('refuses a line account id sent as a list', async () => {
      const res = await api()
        .post('/expenses')
        .set(authHeaders())
        .send(
          expense({
            categories: [
              { index: 1, expenseAccountId: [EXPENSE_ACCOUNT], amount: 10 },
            ],
          }),
        )
        .expect(status(400));
      expect(errorOf(res).type).toBe('INVALID_ID_FIELD');
    });

    it('refuses a credit card line account in another foreign currency', async () => {
      const res = await api()
        .post('/expenses')
        .set(authHeaders())
        .send(
          expense({
            categories: [{ index: 1, expenseAccountId: otherCard, amount: 10 }],
          }),
        )
        .expect(status(400));
      expect(errorOf(res)).toMatchObject({ type: 'CURRENCY_MISMATCH' });
      expect(errorOf(res).payload?.field).toBe('categories');
    });

    it('an edit without currency_code keeps the stored currency and rate', async () => {
      const id = (
        await api()
          .post('/expenses')
          .set(authHeaders())
          .send(
            expense({
              paymentAccountId: HOME_BANK,
              currencyCode: fc,
              exchangeRate: 1.2,
            }),
          )
          .expect(status(201))
      ).body.id;
      await api()
        .put(`/expenses/${id}`)
        .set(authHeaders())
        .send(
          expense({ paymentAccountId: HOME_BANK, description: 'memo edit' }),
        )
        .expect(status(200));
      const saved = body(
        await api()
          .get(`/expenses/${id}`)
          .set(authHeaders())
          .expect(status(200)),
      );
      expect(saved.currency_code).toBe(fc);
      expect(Number(saved.exchange_rate)).toBe(1.2);
      const legs = await fetchLegs('Expense', id);
      expect(legCents(legs, HOME_BANK)).toBe(-6528); // round(54.40 x 1.2)
      expect(totalCents(legs)).toBe(0);
    });

    // A purchase order line can name a foreign bank account, but a check line
    // must be an expense account, which is always home. So the expense type
    // check refuses it before the currency check (FxExpenseDtoSubscriber, kept
    // as defence for other callers) could; the mismatch itself is unit-tested.
    it('a purchase order line in another foreign currency never posts on a check', async () => {
      const vendorId = await createVendor(fc);
      const po = await api()
        .post('/ob/purchase-orders')
        .set(authHeaders())
        .send({
          vendorId,
          poDate: DAY,
          lines: [{ lineType: 'category', accountId: otherBank, amount: 25 }],
        })
        .expect(status(201));
      const res = await api()
        .post('/ob/expenses')
        .set(authHeaders())
        .send(
          expense({
            payeeId: vendorId,
            categories: [],
            purchaseOrderLines: [{ purchaseOrderLineId: po.body.lines[0].id }],
          }),
        )
        .expect(status(400));
      expect(errorOf(res)?.type).toBe('expenses_account_has_invalid_type');
    });

    it('ob/expenses (checks) converts instead of refusing foreign currency', async () => {
      const created = body(
        await api()
          .post('/ob/expenses')
          .set(authHeaders())
          .send(expense())
          .expect(status(201)),
      );
      const saved = body(
        await api()
          .get(`/expenses/${created.id}`)
          .set(authHeaders())
          .expect(status(200)),
      );
      expect(saved.currency_code).toBe(fc);
      const legs = await fetchLegs('Expense', created.id);
      expect(legCents(legs, fcBank)).toBe(-6112);
      expect(totalCents(legs)).toBe(0);
    });
  });

  describe('refund receipts', () => {
    let customerId: number;
    let itemId: number;

    beforeAll(async () => {
      customerId = await createCustomer(fc);
      itemId = await createServiceItem();
    });

    const refundReceipt = (overrides: Record<string, unknown> = {}) =>
      api()
        .post('/ob/refund-receipts')
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: DAY,
          creditNoteNumber: faker.string.uuid(),
          refundAccountId: HOME_BANK,
          branchId: 1,
          warehouseId: 1,
          entries: [{ index: 1, itemId, quantity: 1, rate: 57.07 }],
          ...overrides,
        });

    it('a foreign customer refund takes the stored rate; both halves balance in home and A/R nets to 0.00', async () => {
      const receipt = body(await refundReceipt().expect(status(201)));
      expect(receipt.currency_code).toBe(fc);
      expect(Number(receipt.exchange_rate)).toBeCloseTo(Number(RATE), 9);

      for (const basis of ['accrual', 'cash'] as const) {
        const cn = await fetchLegs('CreditNote', receipt.credit_note_id, basis);
        const rf = await fetchLegs(
          'RefundCreditNote',
          receipt.refund_credit_note_id,
          basis,
        );
        expect(totalCents(cn)).toBe(0);
        expect(totalCents(rf)).toBe(0);
        // round(57.07 x 1.123456789) = 64.12 leaves the home bank.
        expect(legCents(rf, HOME_BANK)).toBe(-6412);
      }
      const cn = await fetchLegs(
        'CreditNote',
        receipt.credit_note_id,
        'accrual',
      );
      const rf = await fetchLegs(
        'RefundCreditNote',
        receipt.refund_credit_note_id,
        'accrual',
      );
      const arNet = [...cn, ...rf]
        .filter((l) => l.contactId === customerId)
        .reduce(
          (s, l) => s + cents(l.debit.amount) - cents(l.credit.amount),
          0,
        );
      expect(arNet).toBe(0);

      const list = body(
        await api()
          .get('/ob/refund-receipts')
          .query({ customerId })
          .set(authHeaders())
          .expect(status(200)),
      );
      const row = list.find((r: any) => r.id === receipt.id);
      expect(row).toMatchObject({ currency_code: fc });
      expect(Number(row.exchange_rate)).toBeCloseTo(Number(RATE), 9);
    });

    it('refuses a refund account in another foreign currency', async () => {
      const res = await refundReceipt({ refundAccountId: otherBank }).expect(
        400,
      );
      expect(errorOf(res).type).toBe('CURRENCY_MISMATCH');
      expect(errorOf(res).payload?.field).toBe('refund_account_id');
    });
  });
});
