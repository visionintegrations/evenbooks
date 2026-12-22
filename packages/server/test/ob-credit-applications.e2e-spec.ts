import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';
import {
  authHeaders,
  cancelTransactionsLock,
  createCustomer,
  createServiceItem,
  createVendor,
  getBaseCurrency,
} from './_utils/gl';
import { allow, signInRestrictedUser } from './_utils/restricted-user';

// Evenbooks P4b (D5): credits applied together with the payment in one transaction; summed
// entries cannot exceed what is due or what a credit has left, even under parallel double submit.
describe('Credits applied with payments (e2e)', () => {
  let customerId: number;
  let vendorId: number;
  let itemId: number;
  const bankAccountId = 1000;
  const server = () => app.getHttpServer();
  const body = (res: request.Response) => res.body.data ?? res.body;
  const errorType = (res: request.Response) => res.body.errors?.[0]?.type;
  const entries = (rate: number) => [{ index: 1, itemId, quantity: 1, rate }];

  beforeAll(async () => {
    await cancelTransactionsLock();
    const currency = await getBaseCurrency();
    customerId = await createCustomer(currency);
    vendorId = await createVendor(currency);
    itemId = await createServiceItem();
  });

  const invoice = async (rate: number) =>
    (
      await request(server())
        .post('/sale-invoices')
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2022-06-01',
          dueDate: '2022-07-01',
          invoiceNo: faker.string.uuid(),
          delivered: true,
          branchId: 1,
          warehouseId: 1,
          entries: entries(rate),
        })
        .expect(201)
    ).body.id;

  const creditMemo = async (rate: number) =>
    (
      await request(server())
        .post('/credit-notes')
        .set(authHeaders())
        .send({
          customerId,
          creditNoteDate: '2022-06-01',
          creditNoteNumber: faker.string.uuid(),
          open: true,
          branchId: 1,
          warehouseId: 1,
          entries: entries(rate),
        })
        .expect(201)
    ).body.id;

  const due = async (invoiceId: number) =>
    Number(
      body(
        await request(server())
          .get(`/sale-invoices/${invoiceId}`)
          .set(authHeaders())
          .expect(200),
      ).due_amount,
    );
  const remaining = async (creditNoteId: number) =>
    Number(
      body(
        await request(server())
          .get(`/credit-notes/${creditNoteId}`)
          .set(authHeaders())
          .expect(200),
      ).credits_remaining,
    );

  const receive = (b: Record<string, unknown>, key?: string) => {
    const req = request(server())
      .post('/ob/receive-payment')
      .set(authHeaders());
    if (key) req.set('Idempotency-Key', key);
    return req.send(b);
  };
  const paymentFor = (invoiceId: number, amount: number) => ({
    customerId,
    paymentDate: '2022-06-02',
    depositAccountId: bankAccountId,
    amount,
    branchId: 1,
    entries: [{ invoiceId, paymentAmount: amount }],
  });

  it('an invoice cannot be edited below its payment plus applied credits', async () => {
    const invoiceId = await invoice(108);
    const creditNoteId = await creditMemo(30);
    await receive({
      customerId,
      payment: paymentFor(invoiceId, 20),
      creditMemos: [{ creditNoteId, entries: [{ invoiceId, amount: 30 }] }],
    }).expect(201);

    const edit = (rate: number) =>
      request(server())
        .put(`/sale-invoices/${invoiceId}`)
        .set(authHeaders())
        .send({
          customerId,
          invoiceDate: '2022-06-01',
          dueDate: '2022-07-01',
          delivered: true,
          branchId: 1,
          warehouseId: 1,
          entries: entries(rate),
        });
    const refused = await edit(49.99);
    expect([refused.status, errorType(refused)]).toEqual([
      400,
      'INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT',
    ]);
    expect(await due(invoiceId)).toBe(58);

    await edit(50).expect(200);
    expect(await due(invoiceId)).toBe(0);
  });

  it('a payment of 78 plus a credit memo of 30 settles an invoice of 108', async () => {
    const invoiceId = await invoice(108);
    const creditNoteId = await creditMemo(30);
    const res = body(
      await receive({
        customerId,
        payment: paymentFor(invoiceId, 78),
        creditMemos: [{ creditNoteId, entries: [{ invoiceId, amount: 30 }] }],
      }).expect(201),
    );
    expect(res.payment_received_id).toBeTruthy();
    expect(await due(invoiceId)).toBeCloseTo(0, 2);
    expect(await remaining(creditNoteId)).toBeCloseTo(0, 2);
  });

  it('credits alone (payment null) settle an invoice', async () => {
    const invoiceId = await invoice(40);
    const creditNoteId = await creditMemo(40);
    const res = body(
      await receive({
        customerId,
        payment: null,
        creditMemos: [{ creditNoteId, entries: [{ invoiceId, amount: 40 }] }],
      }).expect(201),
    );
    expect(res.payment_received_id).toBeNull();
    expect(await due(invoiceId)).toBeCloseTo(0, 2);
  });

  it('refuses split entries above the due amount and changes nothing', async () => {
    const invoiceId = await invoice(100);
    const a = await creditMemo(60);
    const b = await creditMemo(60);
    const res = await receive({
      customerId,
      creditMemos: [
        { creditNoteId: a, entries: [{ invoiceId, amount: 60 }] },
        { creditNoteId: b, entries: [{ invoiceId, amount: 60 }] },
      ],
    }).expect(409);
    expect(errorType(res)).toBe('INVOICE_EXCEEDS_DUE');
    expect(await due(invoiceId)).toBeCloseTo(100, 2);
    expect(await remaining(a)).toBeCloseTo(60, 2);
  });

  it('refuses a duplicate credit and an over-applied credit, and changes nothing', async () => {
    const invoiceId = await invoice(100);
    const creditNoteId = await creditMemo(30);
    const dup = await receive({
      customerId,
      creditMemos: [
        { creditNoteId, entries: [{ invoiceId, amount: 10 }] },
        { creditNoteId, entries: [{ invoiceId, amount: 10 }] },
      ],
    }).expect(400);
    expect(errorType(dup)).toBe('CREDIT_APPLICATION_INVALID');
    const over = await receive({
      customerId,
      payment: paymentFor(invoiceId, 50),
      creditMemos: [{ creditNoteId, entries: [{ invoiceId, amount: 30.01 }] }],
    }).expect(409);
    expect(errorType(over)).toBe('CREDIT_EXCEEDS_REMAINING');
    expect(await due(invoiceId)).toBeCloseTo(100, 2);
    expect(await remaining(creditNoteId)).toBeCloseTo(30, 2);
  });

  it('a role with payment Create but not credit memo Edit gets 403 applying credits, and nothing changes', async () => {
    const invoiceId = await invoice(108);
    const creditNoteId = await creditMemo(30);
    const clerk = await signInRestrictedUser([
      ...allow('PaymentReceive', ['View', 'Create']),
      ...allow('CreditNote', ['View']),
    ]);
    const res = await clerk(request(server()).post('/ob/receive-payment')).send(
      {
        customerId,
        payment: paymentFor(invoiceId, 78),
        creditMemos: [{ creditNoteId, entries: [{ invoiceId, amount: 30 }] }],
      },
    );
    expect(res.status).toBe(403);
    expect(await due(invoiceId)).toBeCloseTo(108, 2);
    expect(await remaining(creditNoteId)).toBeCloseTo(30, 2);
  });

  it('a role with payment Create and credit memo Edit applies credits (positive control)', async () => {
    const invoiceId = await invoice(108);
    const creditNoteId = await creditMemo(30);
    const clerk = await signInRestrictedUser([
      ...allow('PaymentReceive', ['View', 'Create']),
      ...allow('CreditNote', ['View', 'Edit']),
    ]);
    const res = await clerk(request(server()).post('/ob/receive-payment')).send(
      {
        customerId,
        payment: paymentFor(invoiceId, 78),
        creditMemos: [{ creditNoteId, entries: [{ invoiceId, amount: 30 }] }],
      },
    );
    expect(res.status).toBe(201);
    expect(await due(invoiceId)).toBeCloseTo(0, 2);
    expect(await remaining(creditNoteId)).toBeCloseTo(0, 2);
  });

  it('parallel double submit with different keys: one wins, the other is refused, no deadlock', async () => {
    const inv1 = await invoice(50);
    const inv2 = await invoice(50);
    const creditNoteId = await creditMemo(30);
    const [r1, r2] = await Promise.all([
      receive(
        {
          customerId,
          creditMemos: [
            { creditNoteId, entries: [{ invoiceId: inv1, amount: 30 }] },
          ],
        },
        faker.string.uuid(),
      ),
      receive(
        {
          customerId,
          creditMemos: [
            { creditNoteId, entries: [{ invoiceId: inv2, amount: 30 }] },
          ],
        },
        faker.string.uuid(),
      ),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(errorType(loser)).toBe('CREDIT_EXCEEDS_REMAINING');
    expect(await remaining(creditNoteId)).toBeCloseTo(0, 2);
    expect((await due(inv1)) + (await due(inv2))).toBeCloseTo(70, 2);
  });

  it('the same key twice applies once and returns the same result', async () => {
    const invoiceId = await invoice(108);
    const creditNoteId = await creditMemo(30);
    const key = faker.string.uuid();
    const payload = {
      customerId,
      payment: paymentFor(invoiceId, 78),
      creditMemos: [{ creditNoteId, entries: [{ invoiceId, amount: 30 }] }],
    };
    const [r1, r2] = await Promise.all([
      receive(payload, key),
      receive(payload, key),
    ]);
    const ok = [r1, r2].filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    if (ok.length === 2) {
      expect(body(ok[0]).payment_received_id).toBe(
        body(ok[1]).payment_received_id,
      );
    }
    expect(await due(invoiceId)).toBeCloseTo(0, 2);
    expect(await remaining(creditNoteId)).toBeCloseTo(0, 2);
  });

  describe('Pay bills with vendor credits', () => {
    const bill = async (rate: number) =>
      (
        await request(server())
          .post('/bills')
          .set(authHeaders())
          .send({
            vendorId,
            billDate: '2022-06-01',
            dueDate: '2022-07-01',
            billNumber: faker.string.uuid(),
            open: true,
            branchId: 1,
            warehouseId: 1,
            entries: entries(rate),
          })
          .expect(201)
      ).body.id;
    const vendorCredit = async (rate: number) =>
      (
        await request(server())
          .post('/vendor-credits')
          .set(authHeaders())
          .send({
            vendorId,
            vendorCreditDate: '2022-06-01',
            vendorCreditNumber: faker.string.uuid(),
            open: true,
            branchId: 1,
            warehouseId: 1,
            entries: entries(rate),
          })
          .expect(201)
      ).body.id;
    const billDue = async (billId: number) =>
      Number(
        body(
          await request(server())
            .get(`/bills/${billId}`)
            .set(authHeaders())
            .expect(200),
        ).due_amount,
      );
    const pay = (b: Record<string, unknown>) =>
      request(server()).post('/ob/pay-bills').set(authHeaders()).send(b);
    const billPayment = (billId: number, amount: number) => ({
      vendorId,
      paymentAccountId: bankAccountId,
      paymentDate: '2022-06-02',
      amount,
      branchId: 1,
      entries: [{ billId, paymentAmount: amount }],
    });

    it('a vendor credit of 50 plus a payment of 150 settles a bill of 200', async () => {
      const billId = await bill(200);
      const vendorCreditId = await vendorCredit(50);
      const res = body(
        await pay({
          payments: [billPayment(billId, 150)],
          vendorCredits: [
            { vendorCreditId, entries: [{ billId, amount: 50 }] },
          ],
        }).expect(201),
      );
      expect(res.bill_payment_ids).toHaveLength(1);
      expect(await billDue(billId)).toBeCloseTo(0, 2);
    });

    it('refuses credit plus payment above the bill due amount and changes nothing', async () => {
      const billId = await bill(200);
      const vendorCreditId = await vendorCredit(50);
      const res = await pay({
        payments: [billPayment(billId, 150.01)],
        vendorCredits: [{ vendorCreditId, entries: [{ billId, amount: 50 }] }],
      }).expect(409);
      expect(errorType(res)).toBe('BILL_EXCEEDS_DUE');
      expect(await billDue(billId)).toBeCloseTo(200, 2);
    });

    it('parallel double submit of one vendor credit: one wins', async () => {
      const b1 = await bill(50);
      const b2 = await bill(50);
      const vendorCreditId = await vendorCredit(30);
      const [r1, r2] = await Promise.all([
        pay({
          vendorCredits: [
            { vendorCreditId, entries: [{ billId: b1, amount: 30 }] },
          ],
        }),
        pay({
          vendorCredits: [
            { vendorCreditId, entries: [{ billId: b2, amount: 30 }] },
          ],
        }),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([201, 409]);
      expect((await billDue(b1)) + (await billDue(b2))).toBeCloseTo(70, 2);
    });
  });
});
