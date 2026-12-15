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

/** Creates a fresh three-letter currency not used anywhere yet. */
const createCurrency = async (): Promise<string> => {
  const code = `Q${faker.string.alpha({ length: 2, casing: 'upper' })}`;
  await api()
    .post('/currencies')
    .set(authHeaders())
    .send({
      currencyName: `Test ${code}`,
      currencyCode: code,
      currencySign: code,
    })
    .expect(201);
  return code;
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
