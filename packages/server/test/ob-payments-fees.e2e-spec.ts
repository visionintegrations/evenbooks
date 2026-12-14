// Evenbooks M7d: processing fees of online payments on the test provider (no Stripe in CI).
// The test provider must be on before the app boots (init-app-test boots it in beforeAll).
process.env.OB_PAYMENTS_TEST_PROVIDER = 'true';
// A fixed HMAC secret for the simulated provider only (not a payment key).
process.env.OB_PAYMENTS_TEST_WEBHOOK_SECRET = 'm7d-e2e-test-provider-secret';

import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { expectBalanced, fetchLegs, getBaseCurrency } from './_utils/gl';

let customerId: number;
let itemId: number;
let ufId: number;
let clearingId: number;

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const balanceOf = async (accountId: number) => {
  const res = await authed(api().get(`/accounts/${accountId}`));
  return Number((res.body.data ?? res.body.account ?? res.body).amount ?? 0);
};

const createInvoice = async (amount: number) => {
  const res = await authed(api().post('/sale-invoices')).send({
    customerId,
    invoiceDate: '2026-01-10',
    dueDate: '2026-02-10',
    invoiceNo: `M7D-${faker.string.uuid()}`,
    delivered: true,
    entries: [{ index: 1, itemId, quantity: 1, rate: amount }],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
};

const payOnline = async (amount: string, fee?: string) => {
  const invoiceId = await createInvoice(Number(amount));
  const link = await authed(
    api().post(`/ob/invoices/${invoiceId}/share-link`),
  ).send({});
  const started = await api()
    .post(`/ob/public/invoices/${link.body.token}/pay`)
    .send({ amount, method: 'card' });
  expect(started.status).toBe(200);
  const ref = started.body.redirect_url.split('/pay/test/')[1];
  const ok = await api()
    .post(`/ob/payments/test-checkout/${ref}/approve`)
    .send(fee ? { fee } : {});
  expect(ok.body.result).toBe('posted');
  const intents = await authed(
    api().get(`/ob/payments/intents?invoice_id=${invoiceId}`),
  );
  const intent = intents.body.data.find((i: any) => i.provider_ref === ref);
  return { intent, ok, invoiceId };
};

const feesOf = async (intentId: number) =>
  (await authed(api().get(`/ob/payments/intents/${intentId}/fees`))).body
    .data as any[];

const setDeposit = (depositAccountId: number) =>
  authed(api().put('/ob/payments/settings')).send({ depositAccountId });

describe('Evenbooks online payment processing fees (e2e)', () => {
  beforeAll(async () => {
    const baseCurrency = await getBaseCurrency();
    const customer = await authed(api().post('/customers')).send({
      displayName: `M7d Customer ${Date.now()}`,
      customerType: 'business',
      currencyCode: baseCurrency,
    });
    customerId = customer.body.id;
    const item = await authed(api().post('/items')).send({
      name: `M7d Service ${Date.now()}-${faker.string.alphanumeric(4)}`,
      type: 'service',
      sellable: true,
      purchasable: true,
      sellAccountId: 1026,
      costAccountId: 1019,
      sellPrice: 100,
      costPrice: 50,
    });
    itemId = item.body.id;
    const settings = await authed(api().get('/ob/payments/settings'));
    ufId = settings.body.deposit_account_id;
    const clearing = await authed(api().post('/accounts')).send({
      name: `Payments Clearing ${faker.string.alphanumeric(6)}`,
      accountType: 'other-current-asset',
    });
    expect([200, 201]).toContain(clearing.status);
    clearingId = clearing.body.id ?? clearing.body.data?.id;
  });

  afterAll(async () => {
    await setDeposit(ufId);
  });

  it('a clearing deposit account gets one balanced fee document: Dr fee account / Cr clearing', async () => {
    expect((await setDeposit(clearingId)).status).toBe(200);
    const before = await balanceOf(clearingId);
    const { intent, ok } = await payOnline('100', '3.20');
    expect(intent).toMatchObject({ fee_status: 'posted', fee_amount: 3.2 });
    const fees = await feesOf(intent.id);
    expect(fees).toHaveLength(1);
    expect(fees[0]).toMatchObject({
      amount: 3.2,
      deposit_account_id: clearingId,
    });
    const legs = await fetchLegs('ObPaymentFee', fees[0].id);
    expect(legs).toHaveLength(2);
    expectBalanced(legs);
    expect(await balanceOf(clearingId)).toBeCloseTo(before + 96.8, 3);
    // The transactions-by-reference report knows the fee document type.
    const byRef = await authed(
      api()
        .get('/reports/transactions-by-reference')
        .query({ referenceType: 'ObPaymentFee', referenceId: fees[0].id }),
    );
    expect(byRef.status).toBe(200);
    for (const t of byRef.body.transactions) {
      expect(t.reference_type).toBe('ObPaymentFee');
      expect(t.formatted_reference_type).toBe(
        'transaction_type.ob_payment_fee',
      );
    }

    const settings = await authed(api().get('/ob/payments/settings'));
    expect(settings.body.fee_account_id).toBe(fees[0].fee_account_id);
    expect(settings.body.fee_account_name).toBeTruthy();

    // A replayed payment webhook heals nothing twice: still one fee.
    const replay = await api()
      .post('/ob/payments/webhooks/test')
      .set('Content-Type', 'application/json')
      .set('x-ob-test-signature', ok.body.delivery.signature)
      .send(ok.body.delivery.body);
    expect(replay.body.result).toBe('duplicate');
    expect(await feesOf(intent.id)).toHaveLength(1);

    // A full refund leaves the fee standing.
    const refund = await authed(
      api().post(`/ob/payments/intents/${intent.id}/refund`),
    ).send({});
    expect(refund.body.data.status).toBe('refunded');
    expect((await feesOf(intent.id))[0].voided_at).toBeNull();
    expect(await balanceOf(clearingId)).toBeCloseTo(before - 3.2, 3);
  });

  it('a fee can be voided once (corrections): the rows are reversed and the document kept', async () => {
    await setDeposit(clearingId);
    const { intent } = await payOnline('40', '1.50');
    const [fee] = await feesOf(intent.id);
    const before = await balanceOf(clearingId);
    const voided = await authed(
      api().post(`/ob/payments/fees/${fee.id}/void`),
    ).send({ reason: 'Wrong fee' });
    expect(voided.status).toBe(200);
    expect(voided.body.data.void_reason).toBe('Wrong fee');
    expect(await balanceOf(clearingId)).toBeCloseTo(before + 1.5, 3);
    const legs = await fetchLegs('ObPaymentFee', fee.id);
    expect(legs).toHaveLength(4);
    expectBalanced(legs);
    const again = await authed(
      api().post(`/ob/payments/fees/${fee.id}/void`),
    ).send({});
    expect(again.status).toBe(409);
  });

  it('with Undeposited Funds no fee document is posted (the fee goes on the bank deposit)', async () => {
    await setDeposit(ufId);
    const { intent } = await payOnline('50', '1.00');
    expect(intent.fee_status).toBe('on_deposit');
    expect(await feesOf(intent.id)).toEqual([]);
  });

  it('a payment without a fee from the provider records fee_status unknown', async () => {
    await setDeposit(clearingId);
    const { intent } = await payOnline('25');
    expect(intent.fee_status).toBe('unknown');
    expect(await feesOf(intent.id)).toEqual([]);
  });

  it('refuses a fee account that is not an expense account', async () => {
    const res = await authed(api().put('/ob/payments/settings')).send({
      feeAccountId: clearingId,
    });
    expect(res.status).toBe(400);
    expect(res.body.errors?.[0]?.type).toBe('PAYMENT_FEE_ACCOUNT_INVALID');
  });
});
