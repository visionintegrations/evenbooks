// Evenbooks M7a: online payments engine (test provider), invoice share links and the public pay API.
// The test provider must be on before the app boots (init-app-test boots it in beforeAll).
process.env.OB_PAYMENTS_TEST_PROVIDER = 'true';
// A fixed HMAC secret for the simulated provider only (not a payment key), so tests can sign events.
const E2E_SECRET = 'm7a-e2e-test-provider-secret';
process.env.OB_PAYMENTS_TEST_WEBHOOK_SECRET = E2E_SECRET;

import { createHmac } from 'crypto';
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { expectBalanced, fetchLegs, getBaseCurrency } from './_utils/gl';

let customerId: number;
let itemId: number;
let baseCurrency: string;

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const createInvoice = async (amount = 500) => {
  const res = await authed(api().post('/sale-invoices')).send({
    customerId,
    invoiceDate: '2026-01-10',
    dueDate: '2026-02-10',
    invoiceNo: `M7A-${faker.string.uuid()}`,
    delivered: true,
    entries: [{ index: 1, itemId, quantity: 1, rate: amount }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const invoice = async (id: number) => {
  const res = await authed(api().get(`/sale-invoices/${id}`));
  expect(res.status).toBe(200);
  return res.body.data ?? res.body;
};

const shareLink = async (invoiceId: number) => {
  const res = await authed(
    api().post(`/ob/invoices/${invoiceId}/share-link`),
  ).send({});
  expect(res.status).toBe(201);
  expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  return res.body.token as string;
};

const pay = (token: string, amount: string, method = 'card') =>
  api().post(`/ob/public/invoices/${token}/pay`).send({ amount, method });

const providerRefOf = (redirectUrl: string) =>
  redirectUrl.split('/pay/test/')[1];

const approve = (ref: string, amount?: string) =>
  api()
    .post(`/ob/payments/test-checkout/${ref}/approve`)
    .send(amount ? { amount } : {});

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

const intents = async (invoiceId: number) => {
  const res = await authed(
    api().get(`/ob/payments/intents?invoice_id=${invoiceId}`),
  );
  expect(res.status).toBe(200);
  return res.body.data as any[];
};

const paymentsOf = async (invoiceId: number) =>
  (await intents(invoiceId)).filter((i) => i.payment_received_id);

describe('Evenbooks online payments (e2e)', () => {
  beforeAll(async () => {
    baseCurrency = await getBaseCurrency();
    const customer = await authed(api().post('/customers')).send({
      displayName: `M7a Customer ${Date.now()}`,
      customerType: 'business',
      currencyCode: baseCurrency,
    });
    customerId = customer.body.id;
    const item = await authed(api().post('/items')).send({
      name: `M7a Service ${Date.now()}-${faker.string.alphanumeric(4)}`,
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

  it('settings list the enabled test provider and default to Undeposited Funds', async () => {
    const res = await authed(api().get('/ob/payments/settings'));
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(true);
    expect(res.body.provider).toBe('test');
    const uf = await authed(api().get('/ob/undeposited-funds'));
    expect(res.body.deposit_account_id).toBe(uf.body.id ?? uf.body.data?.id);
  });

  it('public view whitelists the invoice and offers payment', async () => {
    const id = await createInvoice(500);
    const token = await shareLink(id);
    const res = await api().get(`/ob/public/invoices/${token}`);
    expect(res.status).toBe(200);
    expect(res.body.invoice.balance_due).toBe(500);
    expect(res.body.payment.payable).toBe(true);
    expect(res.body.payment.methods).toEqual(['card', 'bank']);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('account_id');
    expect(text).not.toContain('cost');
  });

  it('partial then full payment: one Payment Received each, balanced GL, invoice paid', async () => {
    const id = await createInvoice(500);
    const token = await shareLink(id);

    const first = await pay(token, '200.00');
    expect(first.status).toBe(200);
    const ok1 = await approve(providerRefOf(first.body.redirect_url));
    expect(ok1.status).toBe(200);
    expect(ok1.body.status).toBe('succeeded');
    expect(ok1.body.result).toBe('posted');
    const pr1 = ok1.body.payment_received_id;
    expectBalanced(await fetchLegs('PaymentReceive', pr1));
    expect((await invoice(id)).due_amount).toBe(300);

    const status = await api().get(
      `/ob/public/payments/${first.body.public_ref}`,
    );
    expect(status.body.status).toBe('succeeded');

    const second = await pay(token, '300');
    const ok2 = await approve(providerRefOf(second.body.redirect_url));
    expect(ok2.body.result).toBe('posted');
    const inv = await invoice(id);
    expect(inv.due_amount).toBe(0);
    expect(inv.is_fully_paid).toBe(true);

    const payment = await authed(api().get(`/payments-received/${pr1}`));
    expect(
      payment.body.data?.reference_no ?? payment.body.reference_no,
    ).toMatch(/^Online payment /);
  });

  it('R2: amount rules at intent', async () => {
    const id = await createInvoice(100);
    const token = await shareLink(id);
    expect((await pay(token, '0')).body.errors?.[0]?.type).toBe(
      'PORTAL_AMOUNT_INVALID',
    );
    expect((await pay(token, '100.01')).body.errors?.[0]?.type).toBe(
      'PORTAL_AMOUNT_EXCEEDS_BALANCE',
    );
    await authed(api().put(`/ob/invoices/${id}/payment-options`)).send({
      allow_partial: false,
      bank: false,
    });
    expect((await pay(token, '50')).body.errors?.[0]?.type).toBe(
      'PORTAL_PARTIAL_NOT_ALLOWED',
    );
    expect((await pay(token, '100', 'bank')).body.errors?.[0]?.type).toBe(
      'PAYMENT_METHOD_NOT_OFFERED',
    );
  });

  it('R5: re-delivered and parallel deliveries of one event post exactly one payment', async () => {
    const id = await createInvoice(400);
    const token = await shareLink(id);
    const started = await pay(token, '400');
    const ok = await approve(providerRefOf(started.body.redirect_url));
    expect(ok.body.result).toBe('posted');
    const delivery = ok.body.delivery;

    const again = await deliver(delivery);
    expect(again.status).toBe(200);
    expect(again.body.result).toBe('duplicate');
    const parallel = await Promise.all(
      Array.from({ length: 5 }, () => deliver(delivery)),
    );
    for (const r of parallel) {
      expect(r.status).toBe(200);
      expect(r.body.result).toBe('duplicate');
    }
    expect(await paymentsOf(id)).toHaveLength(1);
    expect((await invoice(id)).due_amount).toBe(0);
  });

  it('R5: concurrent first deliveries of a fresh event create one payment', async () => {
    const id = await createInvoice(250);
    const token = await shareLink(id);
    const started = await pay(token, '250');
    const delivery = sign({
      id: `evt_${faker.string.alphanumeric(16)}`,
      type: 'payment.succeeded',
      providerRef: providerRefOf(started.body.redirect_url),
      amountMinor: 25000,
      currency: baseCurrency,
      paidAt: new Date().toISOString(),
      method: 'card',
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => deliver(delivery)),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.result === 'posted')).toHaveLength(1);
    expect(await paymentsOf(id)).toHaveLength(1);
    expect((await invoice(id)).due_amount).toBe(0);
  });

  it('R5: a second event id for an already settled checkout posts nothing', async () => {
    const id = await createInvoice(150);
    const token = await shareLink(id);
    const started = await pay(token, '150');
    const ref = providerRefOf(started.body.redirect_url);
    expect((await approve(ref)).body.result).toBe('posted');
    const other = await deliver(
      sign({
        id: `evt_${faker.string.alphanumeric(16)}`,
        type: 'payment.succeeded',
        providerRef: ref,
        amountMinor: 15000,
        currency: baseCurrency,
        paidAt: new Date().toISOString(),
      }),
    );
    expect(other.body.result).toBe('ignored');
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it('R4: an event in another currency posts nothing and is flagged', async () => {
    const id = await createInvoice(40);
    const token = await shareLink(id);
    const started = await pay(token, '40');
    const res = await deliver(
      sign({
        id: `evt_${faker.string.alphanumeric(16)}`,
        type: 'payment.succeeded',
        providerRef: providerRefOf(started.body.redirect_url),
        amountMinor: 4000,
        currency: baseCurrency === 'JPY' ? 'USD' : 'JPY',
        paidAt: new Date().toISOString(),
      }),
    );
    expect(res.body.result).toBe('flagged');
    const [i] = await intents(id);
    expect(i.review_reason).toBe('currency_mismatch');
    expect(i.payment_received_id).toBeNull();
  });

  it('R3: two checkouts both paid -> second posts as customer credit, flagged', async () => {
    const id = await createInvoice(300);
    const token = await shareLink(id);
    const a = await pay(token, '300');
    const refA = providerRefOf(a.body.redirect_url);
    // A second checkout of another link would cancel nothing; re-share to keep A open.
    const token2 = await shareLink(id);
    const b = await pay(token2, '300');
    const refB = providerRefOf(b.body.redirect_url);

    expect((await approve(refA)).body.result).toBe('posted');
    const second = await approve(refB);
    expect(second.body.result).toBe('flagged');
    const list = await intents(id);
    const flagged = list.find((i) => i.provider_ref === refB);
    expect(flagged.needs_review).toBe(true);
    expect(flagged.review_reason).toContain('overpaid');
    expect(flagged.applied_amount).toBe(0);
    expect(flagged.received_amount).toBe(300);
    expectBalanced(
      await fetchLegs('PaymentReceive', flagged.payment_received_id),
    );
    expect((await invoice(id)).due_amount).toBe(0);

    const queue = await authed(
      api().get('/ob/payments/intents?needs_review=true'),
    );
    expect(queue.body.data.some((i: any) => i.id === flagged.id)).toBe(true);
    const resolved = await authed(
      api().post(`/ob/payments/intents/${flagged.id}/resolve`),
    ).send({ note: 'Customer asked to keep it as credit.' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.needs_review).toBe(false);
  });

  it('R4: approving a different amount posts what was received and flags the mismatch', async () => {
    const id = await createInvoice(500);
    const token = await shareLink(id);
    const started = await pay(token, '500');
    const ok = await approve(providerRefOf(started.body.redirect_url), '150');
    expect(ok.body.result).toBe('flagged');
    const [i] = await intents(id);
    expect(i.review_reason).toBe('amount_mismatch');
    expect(i.received_amount).toBe(150);
    expect((await invoice(id)).due_amount).toBe(350);
  });

  it('R3: a voided invoice paid afterwards becomes customer credit, flagged', async () => {
    const id = await createInvoice(120);
    const token = await shareLink(id);
    const started = await pay(token, '120');
    const ref = providerRefOf(started.body.redirect_url);
    const voided = await authed(api().post(`/sale-invoices/${id}/void`)).send({
      reason: 'M7a test',
    });
    expect([200, 201]).toContain(voided.status);
    const ok = await approve(ref);
    expect(ok.body.result).toBe('flagged');
    const [i] = await intents(id);
    expect(i.review_reason).toContain('invoice_voided');
    expect(i.applied_amount).toBe(0);
    // The engine accepts a Payment Received with no entries: deposit Dr 120 / A/R Cr 120.
    const payment = await authed(
      api().get(`/payments-received/${i.payment_received_id}`),
    );
    expect(payment.status).toBe(200);
    const pr = payment.body.data ?? payment.body;
    expect(pr.amount).toBe(120);
    expect(pr.entries ?? []).toHaveLength(0);
    const legs = await fetchLegs('PaymentReceive', i.payment_received_id);
    expect(legs.length).toBeGreaterThanOrEqual(2);
    expectBalanced(legs);
    const settings = await authed(api().get('/ob/payments/settings'));
    const debit = legs.find((l) => l.debit.amount > 0);
    const credit = legs.find((l) => l.credit.amount > 0);
    expect(debit?.accountId).toBe(settings.body.deposit_account_id);
    expect(debit?.debit.amount).toBe(120);
    expect(credit?.credit.amount).toBe(120);
    expect(credit?.contactId).toBe(customerId);
    // M7b: a voided invoice is no longer viewable through its public link.
    const view = await api().get(`/ob/public/invoices/${token}`);
    expect(view.status).toBe(404);
  });

  it('R4: approving in another currency posts nothing and is flagged', async () => {
    const id = await createInvoice(60);
    const token = await shareLink(id);
    const started = await pay(token, '60');
    const ok = await api()
      .post(
        `/ob/payments/test-checkout/${providerRefOf(started.body.redirect_url)}/approve`,
      )
      .send({ currency: baseCurrency === 'JPY' ? 'USD' : 'JPY' });
    expect(ok.status).toBe(200);
    expect(ok.body.result).toBe('flagged');
    expect(await paymentsOf(id)).toHaveLength(0);
    expect((await invoice(id)).due_amount).toBe(60);
  });

  it('an unknown checkout reference answers 409 so the provider retries', async () => {
    const res = await deliver(
      sign({
        id: `evt_${faker.string.alphanumeric(16)}`,
        type: 'payment.succeeded',
        providerRef: `tst_unknown_${faker.string.alphanumeric(12)}`,
        amountMinor: 1000,
        currency: baseCurrency,
        paidAt: new Date().toISOString(),
      }),
    );
    expect(res.status).toBe(409);
  });

  it('an engine refusal to post (locked period) is flagged for review and answers 2xx', async () => {
    const id = await createInvoice(70);
    const token = await shareLink(id);
    const started = await pay(token, '70');
    const ref = providerRefOf(started.body.redirect_url);
    const lock = await authed(api().put('/transactions-locking/lock')).send({
      module: 'sales',
      lock_to_date: '2099-12-31',
      reason: 'M7a e2e: engine refuses the posting',
    });
    expect(lock.status).toBe(200);
    try {
      const ok = await approve(ref);
      expect(ok.status).toBe(200);
      expect(ok.body.result).toBe('flagged');
      const [i] = await intents(id);
      expect(i.needs_review).toBe(true);
      expect(i.review_reason).toBe('posting_failed');
      expect(i.payment_received_id).toBeNull();
      // A redelivery of the same event is a duplicate, not another 500.
      const again = await deliver(ok.body.delivery);
      expect(again.status).toBe(200);
      expect(again.body.result).toBe('duplicate');
    } finally {
      await authed(api().put('/transactions-locking/cancel-lock')).send({
        module: 'sales',
        reason: 'M7a e2e cleanup',
      });
    }
    expect((await invoice(id)).due_amount).toBe(70);
  });

  it('R7: a declined checkout posts nothing', async () => {
    const id = await createInvoice(80);
    const token = await shareLink(id);
    const started = await pay(token, '80');
    const res = await api()
      .post(
        `/ob/payments/test-checkout/${providerRefOf(started.body.redirect_url)}/decline`,
      )
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('failed');
    expect(res.body.payment_received_id).toBeNull();
    expect(await paymentsOf(id)).toHaveLength(0);
    expect((await invoice(id)).due_amount).toBe(80);
  });

  it('bad or missing signature -> 400 and nothing stored', async () => {
    const id = await createInvoice(90);
    const token = await shareLink(id);
    const started = await pay(token, '90');
    const ref = providerRefOf(started.body.redirect_url);
    const forged = JSON.stringify({
      id: 'evt_forged',
      type: 'payment.succeeded',
      providerRef: ref,
      amountMinor: 9000,
      currency: baseCurrency,
      paidAt: new Date().toISOString(),
    });
    const bad = await deliver({
      body: forged,
      signature: `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
    });
    expect(bad.status).toBe(400);
    const missing = await api()
      .post('/ob/payments/webhooks/test')
      .set('Content-Type', 'application/json')
      .send(forged);
    expect(missing.status).toBe(400);
    expect(await paymentsOf(id)).toHaveLength(0);
    const unknown = await deliver({ body: forged, signature: 'x' });
    expect(unknown.status).toBe(400);
    const noProvider = await api()
      .post('/ob/payments/webhooks/nope')
      .send(forged);
    expect(noProvider.status).toBe(404);
  });

  it('foreign-currency invoices are refused (base currency only)', async () => {
    const other = baseCurrency === 'EUR' ? 'GBP' : 'EUR';
    // M8-FX: foreign customers need multi-currency on.
    await authed(api().post('/ob/fx/settings/enable')).send({});
    const customer = await authed(api().post('/customers')).send({
      displayName: `M7a FX ${Date.now()}`,
      customerType: 'business',
      currencyCode: other,
    });
    const res = await authed(api().post('/sale-invoices')).send({
      customerId: customer.body.id,
      invoiceDate: '2026-01-10',
      dueDate: '2026-02-10',
      invoiceNo: `M7A-FX-${faker.string.uuid()}`,
      exchangeRate: 1.1,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 1, rate: 100 }],
    });
    expect(res.status).toBe(201);
    const token = await shareLink(res.body.id);
    const view = await api().get(`/ob/public/invoices/${token}`);
    expect(view.body.payment.reason).toBe('PORTAL_CURRENCY_UNSUPPORTED');
    expect((await pay(token, '10')).body.errors?.[0]?.type).toBe(
      'PORTAL_CURRENCY_UNSUPPORTED',
    );
  });

  it('tokens are scoped: ObInvoice tokens do not open upstream routes and upstream uuids do not open ours', async () => {
    const id = await createInvoice(60);
    const token = await shareLink(id);
    const upstream = await api().get(`/payment-links/${token}/invoice`);
    expect(upstream.status).not.toBe(200);

    const upstreamLink = await authed(
      api().post(`/sale-invoices/${id}/generate-link`),
    ).send({ publicity: 'public' });
    const uuid =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(
        JSON.stringify(upstreamLink.body),
      )?.[0];
    expect(uuid).toBeDefined();
    const ours = await api().get(`/ob/public/invoices/${uuid}`);
    expect(ours.status).toBe(404);
    const unknown = await api().get(`/ob/public/invoices/${'z'.repeat(43)}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body.errors?.[0]?.type).toBe('PORTAL_LINK_NOT_FOUND');
  });

  it('an expired link answers 410 and a revoked one 404', async () => {
    const id = await createInvoice(70);
    const expired = await authed(
      api().post(`/ob/invoices/${id}/share-link`),
    ).send({ expiry_date: '2020-01-01' });
    const gone = await api().get(`/ob/public/invoices/${expired.body.token}`);
    expect(gone.status).toBe(410);
    const token = await shareLink(id);
    await authed(api().delete(`/ob/invoices/${id}/share-link`));
    expect((await api().get(`/ob/public/invoices/${token}`)).status).toBe(404);
  });

  it('a link allows at most 10 checkouts per hour', async () => {
    const id = await createInvoice(1000);
    const token = await shareLink(id);
    const codes: number[] = [];
    for (let i = 0; i < 11; i += 1) codes.push((await pay(token, '1')).status);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});
