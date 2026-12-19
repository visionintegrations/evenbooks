// Evenbooks M7c/M7d: full and partial refunds of online payments on the test provider (no Stripe in CI).
// The test provider must be on before the app boots (init-app-test boots it in beforeAll).
process.env.OB_PAYMENTS_TEST_PROVIDER = 'true';
// A fixed HMAC secret for the simulated provider only (not a payment key), so tests can sign events.
const E2E_SECRET = 'm7c-e2e-test-provider-secret';
process.env.OB_PAYMENTS_TEST_WEBHOOK_SECRET = E2E_SECRET;

import { createHmac } from 'crypto';
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { expectBalanced, fetchLegs, getBaseCurrency } from './_utils/gl';
import { TenantConnectionFactory } from '../src/modules/Analytics/services/TenantConnectionFactory';
import { up as flagVoidedPayments } from '../src/database/tenant/migrations/20261231120300_ob_flag_voided_online_payments_rerun';

let customerId: number;
let itemId: number;

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const createInvoice = async (amount: number) => {
  const res = await authed(api().post('/sale-invoices')).send({
    customerId,
    invoiceDate: '2026-01-10',
    dueDate: '2026-02-10',
    invoiceNo: `M7C-${faker.string.uuid()}`,
    delivered: true,
    entries: [{ index: 1, itemId, quantity: 1, rate: amount }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const dueOf = async (id: number) => {
  const res = await authed(api().get(`/sale-invoices/${id}`));
  expect(res.status).toBe(200);
  return (res.body.data ?? res.body).due_amount as number;
};

/** Pays an invoice in full online through the test provider; returns the intent and payment ids. */
const payOnline = async (invoiceId: number, amount: string) => {
  const link = await authed(
    api().post(`/ob/invoices/${invoiceId}/share-link`),
  ).send({});
  expect(link.status).toBe(201);
  const started = await api()
    .post(`/ob/public/invoices/${link.body.token}/pay`)
    .send({ amount, method: 'card' });
  expect(started.status).toBe(200);
  const ref = started.body.redirect_url.split('/pay/test/')[1];
  const ok = await api()
    .post(`/ob/payments/test-checkout/${ref}/approve`)
    .send({});
  expect(ok.body.result).toBe('posted');
  const intents = await authed(
    api().get(`/ob/payments/intents?invoice_id=${invoiceId}`),
  );
  const intent = intents.body.data.find((i: any) => i.provider_ref === ref);
  return {
    intentId: intent.id as number,
    paymentId: ok.body.payment_received_id as number,
    ref: ref as string,
  };
};

const refund = (intentId: number, body: Record<string, unknown> = {}) =>
  authed(api().post(`/ob/payments/intents/${intentId}/refund`)).send(body);

const intentOf = async (invoiceId: number, intentId: number) => {
  const res = await authed(
    api().get(`/ob/payments/intents?invoice_id=${invoiceId}`),
  );
  return res.body.data.find((i: any) => i.id === intentId);
};

const deliver = (delivery: { body: string; signature: string }) =>
  api()
    .post('/ob/payments/webhooks/test')
    .set('Content-Type', 'application/json')
    .set('x-ob-test-signature', delivery.signature)
    .send(delivery.body);

const sign = (event: Record<string, unknown>) => {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', E2E_SECRET)
    .update(`${t}.${body}`)
    .digest('hex');
  return { body, signature: `t=${t},v1=${v1}` };
};

/** Net debit - credit per account over a document's legs (all zero once voided). */
const netByAccount = (legs: Awaited<ReturnType<typeof fetchLegs>>) => {
  const net = new Map<number, number>();
  for (const l of legs) {
    net.set(
      l.accountId,
      Math.round(
        ((net.get(l.accountId) ?? 0) + l.debit.amount - l.credit.amount) * 1000,
      ) / 1000,
    );
  }
  return [...net.values()];
};

describe('Evenbooks online payment refunds (e2e)', () => {
  beforeAll(async () => {
    const baseCurrency = await getBaseCurrency();
    const customer = await authed(api().post('/customers')).send({
      displayName: `M7c Customer ${Date.now()}`,
      customerType: 'business',
      currencyCode: baseCurrency,
    });
    customerId = customer.body.id;
    const item = await authed(api().post('/items')).send({
      name: `M7c Service ${Date.now()}-${faker.string.alphanumeric(4)}`,
      type: 'service',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      sellPrice: 100,
      costPrice: 50,
    });
    itemId = item.body.id;
  });

  it('a full refund voids the Payment Received (reversing rows) and reopens the invoice', async () => {
    const invoiceId = await createInvoice(250);
    const { intentId, paymentId } = await payOnline(invoiceId, '250');
    expect(await dueOf(invoiceId)).toBe(0);
    const before = await fetchLegs('PaymentReceive', paymentId);

    const res = await refund(intentId);
    expect(res.status).toBe(200);
    // M7d: the refund row; the test provider confirmed it through the webhook path.
    expect(res.body.refund).toMatchObject({
      status: 'succeeded',
      kind: 'void',
      provider_status: 'pending',
      amount: 250,
    });
    expect(res.body.refund.provider_refund_id).toMatch(/^tr_/);
    expect(res.body.delivery.result).toBe('posted');
    expect(res.body.data).toMatchObject({
      status: 'refunded',
      needs_review: false,
      payment_received_id: paymentId,
    });
    expect(res.body.data.provider_refund_id).toBe(
      res.body.refund.provider_refund_id,
    );

    // A1 void: the payment is kept, zeroed, and its ledger reversed; the invoice is open again.
    const voided = await authed(
      api().get(`/payments-received/${paymentId}/void`),
    );
    expect(voided.status).toBe(200);
    const after = await fetchLegs('PaymentReceive', paymentId);
    expect(after.length).toBe(before.length * 2);
    expectBalanced(after);
    expect(netByAccount(after).every((n) => n === 0)).toBe(true);
    expect(await dueOf(invoiceId)).toBe(250);
  });

  it('a duplicate refund webhook, a second refund event and a second refund request change nothing', async () => {
    const invoiceId = await createInvoice(120);
    const { intentId, paymentId, ref } = await payOnline(invoiceId, '120');
    const first = await refund(intentId);
    expect(first.body.delivery.result).toBe('posted');
    const legs = (await fetchLegs('PaymentReceive', paymentId)).length;

    const replay = await deliver(first.body.delivery);
    expect(replay.status).toBe(200);
    expect(replay.body.result).toBe('duplicate');
    const parallel = await Promise.all(
      Array.from({ length: 3 }, () => deliver(first.body.delivery)),
    );
    expect(parallel.map((r) => r.body.result)).toEqual([
      'duplicate',
      'duplicate',
      'duplicate',
    ]);

    // The provider sends the same refund again under a new event id.
    const other = await deliver(
      sign({
        id: `evt_${faker.string.alphanumeric(16)}`,
        type: 'refund.succeeded',
        providerRef: ref,
        amountMinor: 12000,
        currency: (await intentOf(invoiceId, intentId)).currency_code,
        paidAt: new Date().toISOString(),
        refundId: first.body.refund.provider_refund_id,
      }),
    );
    expect(other.status).toBe(200);
    expect(other.body.result).toBe('ignored');

    const again = await refund(intentId);
    expect(again.status).toBe(409);
    expect(again.body.errors?.[0]?.type).toBe('PAYMENT_ALREADY_REFUNDED');

    expect((await fetchLegs('PaymentReceive', paymentId)).length).toBe(legs);
    expect(await dueOf(invoiceId)).toBe(120);
  });

  it('refunding a payment that is in a bank deposit flags it for review and does not void it (Q3)', async () => {
    const invoiceId = await createInvoice(80);
    const { intentId, paymentId } = await payOnline(invoiceId, '80');
    const payment = await authed(api().get(`/payments-received/${paymentId}`));
    const paymentDate = (payment.body.data ?? payment.body).payment_date;
    const accounts = await authed(api().get('/accounts?structure=flat'));
    const list = accounts.body.accounts ?? accounts.body.data ?? accounts.body;
    const bank = list.find((a: any) => a.account_type === 'bank');
    const deposit = await authed(api().post('/ob/bank-deposits')).send({
      depositAccountId: bank.id,
      depositDate: String(paymentDate).slice(0, 10),
      referenceNo: `DEP-M7C-${faker.string.alphanumeric(6)}`,
      items: [{ type: 'payment_received', id: paymentId }],
    });
    expect([200, 201]).toContain(deposit.status);
    const legs = (await fetchLegs('PaymentReceive', paymentId)).length;

    const res = await refund(intentId);
    expect(res.status).toBe(200);
    expect(res.body.delivery.result).toBe('flagged');
    expect(res.body.data).toMatchObject({
      status: 'refunded',
      needs_review: true,
      review_reason: 'refund_deposited',
    });
    const voided = await authed(
      api().get(`/payments-received/${paymentId}/void`),
    );
    expect(voided.status).toBe(404);
    expect((await fetchLegs('PaymentReceive', paymentId)).length).toBe(legs);
    expect(await dueOf(invoiceId)).toBe(0);

    const queue = await authed(
      api().get('/ob/payments/intents?needs_review=true'),
    );
    expect(queue.body.data.map((i: any) => i.id)).toContain(intentId);
  });

  it('a pending refund that the provider fails puts the payment back, flagged, and can be asked again', async () => {
    const invoiceId = await createInvoice(60);
    const { intentId, paymentId, ref } = await payOnline(invoiceId, '60');
    const legs = (await fetchLegs('PaymentReceive', paymentId)).length;

    // The provider accepts the refund as pending; the outcome comes later.
    const held = await refund(intentId, { testOutcome: 'hold' });
    expect(held.status).toBe(200);
    expect(held.body.refund.status).toBe('pending');
    expect(held.body.delivery).toBeUndefined();
    expect(held.body.data.status).toBe('refunding');
    const refundId = held.body.refund.provider_refund_id;
    const busy = await refund(intentId);
    expect(busy.status).toBe(409);
    expect(busy.body.errors?.[0]?.type).toBe('PAYMENT_REFUND_IN_PROGRESS');

    const currency = (await intentOf(invoiceId, intentId)).currency_code;
    const failure = (id: string, rid: string) =>
      sign({
        id,
        type: 'refund.failed',
        providerRef: ref,
        amountMinor: 6000,
        currency,
        paidAt: new Date().toISOString(),
        refundId: rid,
      });
    // A failure of some other refund does not release this one.
    const stale = await deliver(
      failure(`evt_${faker.string.alphanumeric(16)}`, 'tr_not_this_one'),
    );
    expect(stale.body.result).toBe('ignored');
    expect((await intentOf(invoiceId, intentId)).status).toBe('refunding');

    const failed = failure(`evt_${faker.string.alphanumeric(16)}`, refundId);
    const res = await deliver(failed);
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('flagged');
    expect(await intentOf(invoiceId, intentId)).toMatchObject({
      status: 'succeeded',
      needs_review: true,
      review_reason: 'refund_failed',
      provider_refund_id: null,
    });
    expect((await deliver(failed)).body.result).toBe('duplicate');
    // The books were never touched: the payment stands and the invoice stays paid.
    expect((await fetchLegs('PaymentReceive', paymentId)).length).toBe(legs);
    expect(await dueOf(invoiceId)).toBe(0);
    const queue = await authed(
      api().get('/ob/payments/intents?needs_review=true'),
    );
    expect(queue.body.data.map((i: any) => i.id)).toContain(intentId);

    // The user asks again; this time the refund succeeds and the payment is voided.
    const again = await refund(intentId);
    expect(again.status).toBe(200);
    expect(again.body.refund.provider_refund_id).not.toBe(refundId);
    expect(again.body.delivery.result).toBe('posted');
    expect(again.body.data.status).toBe('refunded');
    expect(await dueOf(invoiceId)).toBe(60);
  });

  it('the test provider can fail a refund itself (refund.failed through the webhook path)', async () => {
    const invoiceId = await createInvoice(30);
    const { intentId } = await payOnline(invoiceId, '30');
    const res = await refund(intentId, { testOutcome: 'fail' });
    expect(res.status).toBe(200);
    expect(res.body.delivery.result).toBe('flagged');
    expect(res.body.data).toMatchObject({
      status: 'succeeded',
      needs_review: true,
      review_reason: 'refund_failed',
    });
    expect((await deliver(res.body.delivery)).body.result).toBe('duplicate');
    expect(await dueOf(invoiceId)).toBe(0);
  });

  it('only a settled online payment can be refunded', async () => {
    const invoiceId = await createInvoice(40);
    const link = await authed(
      api().post(`/ob/invoices/${invoiceId}/share-link`),
    ).send({});
    const started = await api()
      .post(`/ob/public/invoices/${link.body.token}/pay`)
      .send({ amount: '40', method: 'card' });
    expect(started.status).toBe(200);
    const intents = await authed(
      api().get(`/ob/payments/intents?invoice_id=${invoiceId}`),
    );
    const res = await refund(intents.body.data[0].id);
    expect(res.status).toBe(409);
    expect(res.body.errors?.[0]?.type).toBe('PAYMENT_NOT_REFUNDABLE');
    expect((await refund(999999)).status).toBe(404);
  });

  // ---- M7d: partial refunds ----

  const legsTotal = (legs: Awaited<ReturnType<typeof fetchLegs>>) => ({
    debit:
      Math.round(legs.reduce((a, l) => a + l.debit.amount, 0) * 1000) / 1000,
    credit:
      Math.round(legs.reduce((a, l) => a + l.credit.amount, 0) * 1000) / 1000,
  });

  it('M7d: a partial refund posts a balanced refund document and reopens the invoice by that amount', async () => {
    const invoiceId = await createInvoice(200);
    const { intentId, paymentId } = await payOnline(invoiceId, '200');
    const paymentLegs = (await fetchLegs('PaymentReceive', paymentId)).length;

    const res = await refund(intentId, {
      amount: '50.00',
      reason: 'One item returned',
    });
    expect(res.status).toBe(200);
    expect(res.body.refund).toMatchObject({
      status: 'succeeded',
      kind: 'document',
      amount: 50,
      credit_part: 0,
      applied_part: 50,
      reason: 'One item returned',
      source: 'app',
    });
    expect(res.body.data).toMatchObject({
      status: 'succeeded',
      refunded_amount: 50,
      refundable_amount: 150,
      refund_state: 'partial',
      provider_enabled: true,
    });
    const legs = await fetchLegs('ObPaymentRefund', res.body.refund.id);
    expectBalanced(legs);
    expect(legsTotal(legs)).toEqual({ debit: 50, credit: 50 });
    // The transactions-by-reference report knows the refund document type.
    const byRef = await authed(
      api().get('/reports/transactions-by-reference').query({
        referenceType: 'ObPaymentRefund',
        referenceId: res.body.refund.id,
      }),
    );
    expect(byRef.status).toBe(200);
    expect(byRef.body.transactions.length).toBeGreaterThan(0);
    for (const t of byRef.body.transactions) {
      expect(t.reference_type).toBe('ObPaymentRefund');
      expect(t.formatted_reference_type).toBe(
        'transaction_type.ob_payment_refund',
      );
    }
    expect(await dueOf(invoiceId)).toBe(50);
    // The payment itself is untouched and not voided.
    expect((await fetchLegs('PaymentReceive', paymentId)).length).toBe(
      paymentLegs,
    );
    const voided = await authed(
      api().get(`/payments-received/${paymentId}/void`),
    );
    expect(voided.status).toBe(404);

    // Refunded payments are listed for the web Refund action.
    const listed = await authed(
      api().get(
        `/ob/payments/intents?refundable=true&payment_received_id=${paymentId}`,
      ),
    );
    expect(listed.body.data.map((i: any) => i.id)).toEqual([intentId]);
  });

  it('M7d: two partial refunds reach refunded; a third is refused; the payment cannot be voided', async () => {
    const invoiceId = await createInvoice(200);
    const { intentId, paymentId } = await payOnline(invoiceId, '200');
    const first = await refund(intentId, { amount: '50' });
    expect(first.body.refund.kind).toBe('document');
    const over = await refund(intentId, { amount: '150.01' });
    expect(over.status).toBe(409);
    expect(over.body.errors?.[0]?.type).toBe('PAYMENT_REFUND_EXCEEDS_BALANCE');
    const bad = await refund(intentId, { amount: '10.005' });
    expect(bad.status).toBe(400);
    expect(bad.body.errors?.[0]?.type).toBe('PAYMENT_REFUND_AMOUNT_INVALID');

    const rest = await refund(intentId);
    expect(rest.status).toBe(200);
    expect(rest.body.refund).toMatchObject({ kind: 'document', amount: 150 });
    expect(rest.body.data).toMatchObject({
      status: 'refunded',
      refundable_amount: 0,
      refund_state: 'full',
    });
    expect(await dueOf(invoiceId)).toBe(200);

    const third = await refund(intentId, { amount: '1' });
    expect(third.status).toBe(409);
    const replay = await deliver(rest.body.delivery);
    expect(replay.body.result).toBe('duplicate');

    const a1 = await authed(
      api().post(`/payments-received/${paymentId}/void`),
    ).send({
      reason: 'e2e',
    });
    expect(a1.status).toBeGreaterThanOrEqual(400);
    const history = await authed(
      api().get(`/ob/payments/intents/${intentId}/refunds`),
    );
    expect(history.body.data.map((r: any) => r.amount)).toEqual([150, 50]);
  });

  it('M7d: refunding an overpayment takes the customer credit first and leaves the invoice paid', async () => {
    const invoiceId = await createInvoice(100);
    const link = await authed(
      api().post(`/ob/invoices/${invoiceId}/share-link`),
    ).send({});
    const started = await api()
      .post(`/ob/public/invoices/${link.body.token}/pay`)
      .send({ amount: '100', method: 'card' });
    const ref = started.body.redirect_url.split('/pay/test/')[1];
    const ok = await api()
      .post(`/ob/payments/test-checkout/${ref}/approve`)
      .send({ amount: '130' });
    expect(ok.body.payment_received_id).toBeTruthy();
    const intents = await authed(
      api().get(`/ob/payments/intents?invoice_id=${invoiceId}`),
    );
    const intent = intents.body.data.find((i: any) => i.provider_ref === ref);

    const res = await refund(intent.id, { amount: '30' });
    expect(res.status).toBe(200);
    expect(res.body.refund).toMatchObject({
      kind: 'document',
      credit_part: 30,
      applied_part: 0,
    });
    expect(await dueOf(invoiceId)).toBe(0);
  });

  it('M7d: a partial refund of a deposited payment posts nothing and is flagged (Q3)', async () => {
    const invoiceId = await createInvoice(80);
    const { intentId, paymentId } = await payOnline(invoiceId, '80');
    const payment = await authed(api().get(`/payments-received/${paymentId}`));
    const paymentDate = (payment.body.data ?? payment.body).payment_date;
    const accounts = await authed(api().get('/accounts?structure=flat'));
    const list = accounts.body.accounts ?? accounts.body.data ?? accounts.body;
    const bank = list.find((a: any) => a.account_type === 'bank');
    const deposit = await authed(api().post('/ob/bank-deposits')).send({
      depositAccountId: bank.id,
      depositDate: String(paymentDate).slice(0, 10),
      referenceNo: `DEP-M7D-${faker.string.alphanumeric(6)}`,
      items: [{ type: 'payment_received', id: paymentId }],
    });
    expect([200, 201]).toContain(deposit.status);

    const res = await refund(intentId, { amount: '20' });
    expect(res.status).toBe(200);
    expect(res.body.refund).toMatchObject({
      kind: 'none',
      review_reason: 'refund_deposited',
    });
    expect(res.body.data).toMatchObject({
      status: 'succeeded',
      needs_review: true,
      review_reason: 'refund_deposited',
      refundable_amount: 60,
    });
    expect(await fetchLegs('ObPaymentRefund', res.body.refund.id)).toEqual([]);
    expect(await dueOf(invoiceId)).toBe(0);
  });

  it('M7d: a refund made at the provider (no attempt id) posts one document; the same refund again changes nothing', async () => {
    const invoiceId = await createInvoice(100);
    const { intentId, ref } = await payOnline(invoiceId, '100');
    const res = await api()
      .post(`/ob/payments/test-checkout/${ref}/provider-refund`)
      .send({ amount: '30.00' });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe('posted');
    const history = await authed(
      api().get(`/ob/payments/intents/${intentId}/refunds`),
    );
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0]).toMatchObject({
      source: 'provider',
      kind: 'document',
      amount: 30,
    });
    expect(await dueOf(invoiceId)).toBe(30);

    // The same refund id under a new event id: already settled.
    const again = await deliver(
      sign({
        id: `evt_${faker.string.alphanumeric(16)}`,
        type: 'refund.succeeded',
        providerRef: ref,
        amountMinor: 3000,
        currency: (await intentOf(invoiceId, intentId)).currency_code,
        paidAt: new Date().toISOString(),
        refundId: res.body.refund_id,
      }),
    );
    expect(again.body.result).toBe('ignored');
    expect(await dueOf(invoiceId)).toBe(30);
  });

  it('the voided-payment backfill flags only unreviewed, unrefunded payments, and is idempotent', async () => {
    const reason = 'payment voided; refund at provider not issued';
    const voidedInvoice = await createInvoice(70);
    const voided = await payOnline(voidedInvoice, '70');
    const res = await authed(
      api().post(`/payments-received/${voided.paymentId}/void`),
    ).send({ reason: 'Backfill test' });
    expect([200, 201]).toContain(res.status);
    const refundedInvoice = await createInvoice(60);
    const refunded = await payOnline(refundedInvoice, '60');
    expect((await refund(refunded.intentId)).status).toBe(200);
    const liveInvoice = await createInvoice(50);
    const live = await payOnline(liveInvoice, '50');

    const knex = app
      .get(TenantConnectionFactory, { strict: false })
      .createTenantKnex(orgainzationId);
    try {
      // As if voided before the subscriber existed: no flag and no note.
      await knex('ob_payment_intents')
        .where({ id: voided.intentId })
        .update({ needs_review: false, review_reason: null });

      await flagVoidedPayments(knex);
      expect(await intentOf(voidedInvoice, voided.intentId)).toMatchObject({
        status: 'succeeded',
        needs_review: true,
        review_reason: reason,
      });
      expect(await intentOf(refundedInvoice, refunded.intentId)).toMatchObject({
        status: 'refunded',
        needs_review: false,
      });
      expect(await intentOf(liveInvoice, live.intentId)).toMatchObject({
        status: 'succeeded',
        needs_review: false,
      });

      // A reviewer clears the flag: a re-run does not raise it again, even without a note.
      const resolved = await authed(
        api().post(`/ob/payments/intents/${voided.intentId}/resolve`),
      ).send({ note: 'Refunded at the provider' });
      expect([200, 201]).toContain(resolved.status);
      await flagVoidedPayments(knex);
      expect(await intentOf(voidedInvoice, voided.intentId)).toMatchObject({
        needs_review: false,
      });
      await knex('ob_payment_intents')
        .where({ id: voided.intentId })
        .update({ review_reason: null });
      await flagVoidedPayments(knex);
      expect(await intentOf(voidedInvoice, voided.intentId)).toMatchObject({
        needs_review: false,
      });
    } finally {
      await knex.destroy();
    }
  });
});
