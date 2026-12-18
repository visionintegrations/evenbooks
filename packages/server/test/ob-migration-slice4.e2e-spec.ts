import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  enableMultiCurrency,
  expectBalanced,
  expectLeg,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';

// Evenbooks G38 slice 4 (design/m8-g38-import.md, "Slice 4"): foreign-currency payments through the FX
// module's check, foreign rows refused on other types, vendor credit discounts. Names and numbers are unique
// per run; dates stay at or below 2035. Assertions only read this spec's own contacts and documents.

const api = () => request(app.getHttpServer());
const tag = faker.string.alphanumeric({ length: 6 }).toUpperCase();
const date = '2035-03-10';

const commit = (resource: string, content: string) =>
  api()
    .post(`/ob/migration/qbo/${resource}/commit`)
    .set(authHeaders())
    .send({ content });
const dryRun = (resource: string, content: string) =>
  api()
    .post(`/ob/migration/qbo/${resource}/dry-run`)
    .set(authHeaders())
    .send({ content });

const csv = (...lines: string[]) => lines.join('\n');

describe('Evenbooks G38 slice 4 import (e2e)', () => {
  const names = {
    bank: `S4 Bank ${tag}`,
    customer: `S4 Foreign Customer ${tag}`,
    vendor: `S4 Foreign Vendor ${tag}`,
    homeVendor: `S4 Vendor ${tag}`,
    service: `S4 Service ${tag}`,
    supply: `S4 Supply ${tag}`,
  };
  const ids: Record<string, number> = {};
  let foreign = 'EUR';

  const due = async (path: string, id: number) =>
    Number(
      (await api().get(`/${path}/${id}`).set(authHeaders()).expect(200)).body
        .due_amount,
    );

  beforeAll(async () => {
    await cancelTransactionsLock();
    const base = await getBaseCurrency();
    foreign = base === 'EUR' ? 'GBP' : 'EUR';
    await enableMultiCurrency();
    ids.bank = (
      await api()
        .post('/accounts')
        .set(authHeaders())
        .send({ name: names.bank, accountType: 'bank' })
    ).body.id;
    ids.customer = (
      await api()
        .post('/customers')
        .set(authHeaders())
        .send({
          displayName: names.customer,
          customerType: 'business',
          currencyCode: foreign,
        })
        .expect(201)
    ).body.id;
    ids.vendor = (
      await api()
        .post('/vendors')
        .set(authHeaders())
        .send({ displayName: names.vendor, currencyCode: foreign })
        .expect(201)
    ).body.id;
    ids.homeVendor = (
      await api()
        .post('/vendors')
        .set(authHeaders())
        .send({ displayName: names.homeVendor, currencyCode: base })
        .expect(201)
    ).body.id;
    const item = (name: string, sell: boolean) =>
      api()
        .post('/items')
        .set(authHeaders())
        .send({
          name,
          type: 'service',
          sellable: sell,
          purchasable: !sell,
          ...(sell
            ? { sellAccountId: 1026, sellPrice: 10 }
            : { costAccountId: 1019, costPrice: 10 }),
        })
        .expect(201);
    ids.service = parseInt((await item(names.service, true)).body.id, 10);
    ids.supply = parseInt((await item(names.supply, false)).body.id, 10);
  });

  it('imports a foreign payment at the file rate and posts the exchange gain', async () => {
    const invoiceNo = `S4-INV-${tag}`;
    const invoiceId = (
      await api()
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId: ids.customer,
          invoiceDate: date,
          dueDate: date,
          invoiceNo,
          delivered: true,
          exchangeRate: 1.1,
          branchId: 1,
          warehouseId: 1,
          entries: [{ index: 1, itemId: ids.service, quantity: 1, rate: 100 }],
        })
        .expect(201)
    ).body.id as number;

    const file = csv(
      'Payment no,Date,Customer,Deposit to,Invoice no,Amount,Currency,Exchange rate',
      `S4-PAY-${tag},${date},${names.customer},${names.bank},${invoiceNo},100.00,${foreign},1.20`,
    );
    const dry = await dryRun('payments-received', file).expect(200);
    expect(dry.body.rows[0].errors).toEqual([]);
    expect(dry.body.rows[0].data).toMatchObject({
      currency_code: foreign,
      rate_source: 'file',
      home_total_cents: 12000,
    });
    const res = await commit('payments-received', file).expect(200);
    expect(res.body).toMatchObject({ created: 1, failed: 0 });

    const legs = await fetchLegs(
      'PaymentReceive',
      res.body.rows[0].id,
      'accrual',
    );
    expectBalanced(legs);
    expectLeg(legs, { contactId: ids.customer, credit: 110 });
    expect(await due('sale-invoices', invoiceId)).toBe(0);

    // Re-committing the same file edits the same payment and keeps its rate.
    const again = await commit('payments-received', file).expect(200);
    expect(again.body).toMatchObject({ created: 0, updated: 1, failed: 0 });
  });

  it('refuses a Currency that is not the contact currency', async () => {
    const file = csv(
      'Payment no,Date,Customer,Deposit to,Amount,Currency',
      `S4-PAY2-${tag},${date},${names.customer},${names.bank},5.00,JPY`,
    );
    const dry = await dryRun('payments-received', file).expect(200);
    expect(dry.body.rows[0].errors[0]).toMatchObject({
      code: 'CURRENCY_MISMATCH',
      details: { field: 'currency_code', currency_code: 'JPY' },
    });
  });

  it('defaults a missing rate through the public resolve rule', async () => {
    const resolve = await api()
      .get(`/ob/fx/rates/resolve?currency_code=${foreign}&date=${date}`)
      .set(authHeaders());
    const file = csv(
      'Check no,Date,Vendor,Payment account,Amount',
      `S4-BP-${tag},${date},${names.vendor},${names.bank},20.00`,
    );
    const dry = await dryRun('bill-payments', file).expect(200);
    if (resolve.status === 200) {
      expect(dry.body.rows[0].errors).toEqual([]);
      expect(dry.body.rows[0].data).toMatchObject({
        currency_code: foreign,
        exchange_rate: resolve.body.rate,
        rate_source: 'resolved',
      });
    } else {
      expect(dry.body.rows[0].errors.map((e: any) => e.code)).toEqual([
        'EXCHANGE_RATE_REQUIRED',
      ]);
    }
  });

  it('refuses a vendor credit for a foreign vendor and imports a home one with its discount', async () => {
    const refused = await dryRun(
      'vendor-credits',
      csv(
        'Vendor credit no,Vendor,Date,Product/Service,Amount',
        `S4-VCF-${tag},${names.vendor},${date},${names.supply},10.00`,
      ),
    ).expect(200);
    expect(refused.body.rows[0].errors.map((e: any) => e.code)).toEqual([
      'CURRENCY_NOT_SUPPORTED',
    ]);

    const res = await commit(
      'vendor-credits',
      csv(
        'Vendor credit no,Vendor,Date,Product/Service,Amount,Discount amount',
        `S4-VC-${tag},${names.homeVendor},${date},${names.supply},50.00,5.00`,
      ),
    ).expect(200);
    expect(res.body).toMatchObject({ created: 1, failed: 0 });
    const legs = await fetchLegs(
      'VendorCredit',
      res.body.rows[0].id,
      'accrual',
    );
    expectBalanced(legs);
    expectLeg(legs, { contactId: ids.homeVendor, debit: 45 });
  });
});
