import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  createCustomer,
  enableMultiCurrency,
  getBaseCurrency,
} from './_utils/gl';

const api = () => request(app.getHttpServer());

/**
 * Creates a fresh three-letter currency not used anywhere yet. The shared test
 * tenant is never reset, so a random code can already exist: retry on that.
 */
const createCurrency = async (): Promise<string> => {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = faker.string.alpha({ length: 3, casing: 'upper' });
    const res = await api()
      .post('/currencies')
      .set(authHeaders())
      .send({
        currencyName: `Test ${code}`,
        currencyCode: code,
        currencySign: code,
      });
    if (res.status === 201) return code;
    if (res.body?.errors?.[0]?.type !== 'CURRENCY_CODE_EXISTS') {
      throw new Error(
        `Creating currency ${code} failed: ${res.status} ${JSON.stringify(res.body)}`,
      );
    }
  }
  throw new Error('No free three-letter currency code after 10 attempts');
};

/** Creates a cash account in the home currency. */
const createHomeAccount = async (base: string): Promise<number> => {
  const res = await api()
    .post('/accounts')
    .set(authHeaders())
    .send({
      name: `FX delete guard cash ${Date.now()}-${faker.string.alphanumeric({ length: 4 })}`,
      accountType: 'cash',
      code: faker.string.alphanumeric({ length: 6 }).toUpperCase(),
      currencyCode: base,
    })
    .expect(201);
  return res.body.id;
};

const deleteCurrency = (code: string) =>
  api().delete(`/currencies/${code}`).set(authHeaders());

describe('M8-FX currency delete guard and feed status (e2e)', () => {
  beforeAll(async () => {
    await enableMultiCurrency();
  });

  it('deletes an unused currency', async () => {
    const code = await createCurrency();
    await deleteCurrency(code).expect(200);
  });

  it('refuses a currency used by a customer', async () => {
    const code = await createCurrency();
    await createCustomer(code);
    const res = await deleteCurrency(code).expect(400);
    expect(res.body.errors[0].type).toBe('CURRENCY_IN_USE');
    expect(res.body.errors[0].message).toContain('customers or vendors');
  });

  it('refuses a currency used by an account', async () => {
    const code = await createCurrency();
    await api()
      .post('/accounts')
      .set(authHeaders())
      .send({
        name: `FX delete guard bank ${Date.now()}-${faker.string.alphanumeric({ length: 4 })}`,
        accountType: 'bank',
        code: faker.string.alphanumeric({ length: 6 }).toUpperCase(),
        currencyCode: code,
      })
      .expect(201);
    const res = await deleteCurrency(code).expect(400);
    expect(res.body.errors[0].type).toBe('CURRENCY_IN_USE');
  });

  it('refuses a currency used only by a posted manual journal', async () => {
    const code = await createCurrency();
    const base = await getBaseCurrency();
    const [debit, credit] = [
      await createHomeAccount(base),
      await createHomeAccount(base),
    ];
    await api()
      .post('/manual-journals')
      .set(authHeaders())
      .send({
        date: '2025-06-01',
        reference: faker.string.uuid(),
        journalNumber: faker.string.uuid(),
        currencyCode: code,
        exchangeRate: 1.25,
        publish: true,
        entries: [
          { index: 1, debit: 100, credit: 0, accountId: debit },
          { index: 2, debit: 0, credit: 100, accountId: credit },
        ],
      })
      .expect(201);
    const res = await deleteCurrency(code).expect(400);
    expect(res.body.errors[0].type).toBe('CURRENCY_IN_USE');
    expect(res.body.errors[0].message).toContain('transactions');
  });

  it('refuses the home currency, whatever its case', async () => {
    const base = await getBaseCurrency();
    const res = await deleteCurrency(base.toLowerCase()).expect(400);
    expect(res.body.errors[0].type).toBe('CANNOT_DELETE_BASE_CURRENCY');
  });

  it('refuses the home currency', async () => {
    const base = await getBaseCurrency();
    const res = await deleteCurrency(base).expect(400);
    expect(res.body.errors[0].type).toBe('CANNOT_DELETE_BASE_CURRENCY');
  });

  it('reports whether an exchange-rate feed is configured', async () => {
    const res = await api()
      .get('/ob/fx/settings')
      .set(authHeaders())
      .expect(200);
    expect(typeof res.body.feed_configured).toBe('boolean');
    expect(res.body.feed_configured).toBe(
      !!process.env.OPEN_EXCHANGE_RATE_APP_ID?.trim(),
    );
  });
});
