import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  expectBalanced,
  expectLeg,
  fetchLegs,
  getBaseCurrency,
} from './_utils/gl';

// Evenbooks G38 slice 3 (design/m8-g38-import.md, "Slice 3"): unapplied payments, credits applied in the
// file, transaction discounts. Names and numbers are unique per run; dates stay below 2040.

const api = () => request(app.getHttpServer());
const tag = faker.string.alphanumeric({ length: 6 }).toUpperCase();
const date = '2034-05-10';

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

describe('Evenbooks G38 slice 3 import (e2e)', () => {
  const names = {
    bank: `S3 Bank ${tag}`,
    customer: `S3 Customer ${tag}`,
    vendor: `S3 Vendor ${tag}`,
    service: `S3 Service ${tag}`,
    supply: `S3 Supply ${tag}`,
  };
  const ids: Record<string, number> = {};

  const invoice = async (no: string, rate: number) => {
    const res = await api()
      .post('/sale-invoices')
      .set(authHeaders())
      .send({
        customerId: ids.customer,
        invoiceDate: date,
        dueDate: date,
        invoiceNo: no,
        delivered: true,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId: ids.service, quantity: 1, rate }],
      })
      .expect(201);
    return res.body.id as number;
  };
  const bill = async (no: string, rate: number) => {
    const res = await api()
      .post('/bills')
      .set(authHeaders())
      .send({
        vendorId: ids.vendor,
        billDate: date,
        dueDate: date,
        billNumber: no,
        open: true,
        branchId: 1,
        warehouseId: 1,
        entries: [{ index: 1, itemId: ids.supply, quantity: 1, rate }],
      })
      .expect(201);
    return res.body.id as number;
  };
  const due = async (path: string, id: number) =>
    Number(
      (await api().get(`/${path}/${id}`).set(authHeaders()).expect(200)).body
        .due_amount,
    );

  beforeAll(async () => {
    await cancelTransactionsLock();
    const currencyCode = await getBaseCurrency();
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
          currencyCode,
        })
        .expect(201)
    ).body.id;
    ids.vendor = (
      await api()
        .post('/vendors')
        .set(authHeaders())
        .send({ displayName: names.vendor, currencyCode })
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

  it('imports a payment larger than its invoice; the excess is customer credit', async () => {
    const invoiceId = await invoice(`S3-INV-1-${tag}`, 100);
    const file = csv(
      'Payment no,Date,Customer,Deposit to,Invoice no,Amount,Total amount',
      `S3-PAY-${tag},${date},${names.customer},${names.bank},S3-INV-1-${tag},100.00,130.00`,
    );
    const dry = await dryRun('payments-received', file).expect(200);
    expect(dry.body.rows[0].data).toMatchObject({ unapplied_cents: 3000 });
    const res = await commit('payments-received', file).expect(200);
    expect(res.body).toMatchObject({ created: 1, failed: 0 });
    const paymentId = res.body.rows[0].id;

    const legs = await fetchLegs('PaymentReceive', paymentId, 'accrual');
    expectBalanced(legs);
    expectLeg(legs, { contactId: ids.customer, credit: 130 });
    expect(await due('sale-invoices', invoiceId)).toBe(0);

    const credits = await api()
      .get(`/ob/customers/${ids.customer}/credits`)
      .set(authHeaders())
      .expect(200);
    expect(Number(credits.body.total)).toBe(30);

    const again = await commit('payments-received', file).expect(200);
    expect(again.body).toMatchObject({ created: 0, updated: 1, failed: 0 });
  });

  it('imports a bill payment with no bill as a vendor prepayment', async () => {
    const file = csv(
      'Check no,Date,Vendor,Payment account,Amount',
      `S3-BP-${tag},${date},${names.vendor},${names.bank},20.00`,
    );
    const res = await commit('bill-payments', file).expect(200);
    expect(res.body).toMatchObject({ created: 1, failed: 0 });
    const legs = await fetchLegs('BillPayment', res.body.rows[0].id, 'accrual');
    expectBalanced(legs);
    expectLeg(legs, { contactId: ids.vendor, debit: 20 });
  });

  it('applies a discounted credit memo to the named invoice, never above its balance', async () => {
    const invoiceId = await invoice(`S3-INV-2-${tag}`, 50);
    const file = csv(
      'Credit memo no,Customer,Date,Product/Service,Amount,Discount %,Apply to invoice,Amount applied',
      `S3-CM-${tag},${names.customer},${date},${names.service},40.00,10,S3-INV-2-${tag},20.00`,
    );
    const res = await commit('credit-memos', file).expect(200);
    expect(res.body).toMatchObject({ created: 1, failed: 0 });
    const creditId = res.body.rows[0].id;
    const legs = await fetchLegs('CreditNote', creditId, 'accrual');
    expectBalanced(legs);
    expectLeg(legs, { contactId: ids.customer, credit: 36 });
    expect(await due('sale-invoices', invoiceId)).toBe(30);

    // Re-importing applies nothing again.
    await commit('credit-memos', file).expect(200);
    expect(await due('sale-invoices', invoiceId)).toBe(30);

    const over = csv(
      'Credit memo no,Customer,Date,Product/Service,Amount,Apply to invoice,Amount applied',
      `S3-CM2-${tag},${names.customer},${date},${names.service},40.00,S3-INV-2-${tag},30.01`,
    );
    const dry = await dryRun('credit-memos', over).expect(200);
    expect(dry.body.rows[0].errors.map((e: any) => e.code)).toEqual([
      'CREDIT_EXCEEDS_BALANCE',
    ]);
  });

  it('applies a vendor credit to a bill', async () => {
    const billId = await bill(`S3-BILL-${tag}`, 80);
    const file = csv(
      'Vendor credit no,Vendor,Date,Product/Service,Amount,Apply to bill,Amount applied',
      `S3-VC-${tag},${names.vendor},${date},${names.supply},12.00,S3-BILL-${tag},12.00`,
    );
    const res = await commit('vendor-credits', file).expect(200);
    expect(res.body).toMatchObject({ created: 1, failed: 0 });
    expect(await due('bills', billId)).toBe(68);
  });

  it('imports a sales receipt discount as an amount and keeps the journal balanced', async () => {
    const file = csv(
      'Sales receipt no,Customer,Date,Deposit to,Product/Service,Qty,Rate,Discount',
      `S3-SR-${tag},${names.customer},${date},${names.bank},${names.service},2,25.00,5.00`,
    );
    const res = await commit('sales-receipts', file).expect(200);
    expect(res.body).toMatchObject({ created: 1, failed: 0 });
    const legs = await fetchLegs('SaleReceipt', res.body.rows[0].id, 'accrual');
    expectBalanced(legs);
    expectLeg(legs, { debit: 45 });
  });
});
