// Evenbooks: provider events that arrive while a company is suspended, and their replay after it is
// reactivated. The test provider must be on before the app boots (init-app-test boots it).
process.env.OB_PAYMENTS_TEST_PROVIDER = 'true';
const E2E_SECRET = 'held-e2e-test-provider-secret';
process.env.OB_PAYMENTS_TEST_WEBHOOK_SECRET = E2E_SECRET;

import { createHmac } from 'crypto';
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { getQueueToken } from '@nestjs/bullmq';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Queue } from 'bullmq';
import knexFactory, { Knex } from 'knex';
import * as moment from 'moment-timezone';
import { ClsService } from 'nestjs-cls';
import { events } from '@/common/events/events';
import {
  SystemKnexConnection,
  SystemKnexConnectionConfigure,
} from '@/modules/System/SystemDB/SystemDB.constants';
import { HeldWebhooksProcessor } from '@/modules/ob/HeldWebhooks/HeldWebhooks.processor';
import {
  OB_HELD_WEBHOOKS_QUEUE,
  OB_HELD_WEBHOOKS_REPLAY_JOB,
} from '@/modules/ob/HeldWebhooks/HeldWebhooksQueue.service';
import { SystemCompanySuspensionService } from '@/modules/ob/SystemAdmin/SystemCompanySuspension.service';
import { HeldWebhooksService } from '@/modules/ob/TenantSuspension/HeldWebhooks.service';
import {
  app,
  authenticatedUserId,
  AuthorizationHeader,
  orgainzationId,
} from './init-app-test';
import { expectBalanced, fetchLegs, getBaseCurrency } from './_utils/gl';

const migration = require('../src/database/system/migrations/20261224000003_ob_held_webhooks.js');

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Evenbooks provider events of a suspended company (e2e)', () => {
  let knex: Knex;
  let queue: Queue;
  let tenantId: number;
  let companyName: string;
  let currency: string;
  let customerId: number;
  let itemId: number;

  const post = async (path: string, body: object = {}) => {
    const res = await authed(api().post(path)).send(body);
    expect([path, res.status < 300]).toEqual([path, true]);
    return res.body;
  };
  const createInvoice = async (amount: number) =>
    (
      await post('/sale-invoices', {
        customerId,
        invoiceDate: '2026-01-10',
        dueDate: '2026-02-10',
        invoiceNo: `HELD-${faker.string.uuid()}`,
        delivered: true,
        entries: [{ index: 1, itemId, quantity: 1, rate: amount }],
      })
    ).id as number;
  const dueAmount = async (id: number) => {
    const res = await authed(api().get(`/sale-invoices/${id}`)).expect(200);
    return (res.body.data ?? res.body).due_amount;
  };

  /** An invoice whose customer has opened the checkout, and its payment. */
  const openCheckout = async (amount: number) => {
    const invoiceId = await createInvoice(amount);
    const { token } = await post(`/ob/invoices/${invoiceId}/share-link`);
    const res = await api()
      .post(`/ob/public/invoices/${token}/pay`)
      .send({ amount: String(amount), method: 'card' })
      .expect(200);
    const providerRef = res.body.redirect_url.split('/pay/test/')[1];
    const intent = async () =>
      (
        await authed(
          api().get(`/ob/payments/intents?invoice_id=${invoiceId}`),
        ).expect(200)
      ).body.data[0];
    const event = (type: string, secondsAgo = 0) => ({
      id: `evt_${faker.string.alphanumeric(16)}`,
      type,
      providerRef,
      amountMinor: amount * 100,
      currency,
      paidAt: new Date(Date.now() - secondsAgo * 1000).toISOString(),
      method: 'card',
    });
    return { invoiceId, intent, event };
  };
  const deliver = async (event: { id: string }) => {
    const body = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', E2E_SECRET)
      .update(`${t}.${body}`)
      .digest('hex');
    const res = await api()
      .post('/ob/payments/webhooks/test')
      .set('Content-Type', 'application/json')
      .set('x-ob-test-signature', `t=${t},v1=${v1}`)
      .send(body);
    expect(res.status).toBe(200);
    return res.body.result as string;
  };

  /** The old Stripe webhook, after it checked the signature. */
  const emitCheckout = (
    invoiceId: number,
    amount: number,
    paidAt: string,
    id = faker.string.alphanumeric(16),
  ) =>
    app.get(ClsService).run(() =>
      app
        .get(EventEmitter2)
        .emitAsync(events.stripeWebhooks.onCheckoutSessionCompleted, {
          event: {
            id: `evt_${id}`,
            created: Math.floor(new Date(paidAt).getTime() / 1000),
            data: {
              object: {
                id: `cs_${id}`,
                metadata: {
                  tenantId: String(tenantId),
                  saleInvoiceId: String(invoiceId),
                },
                amount_total: amount * 100,
                payment_intent: `pi_${id}`,
              },
            },
          },
        }),
    );

  const held = () => app.get(HeldWebhooksService, { strict: false });
  const suspend = (trx: Knex = knex) =>
    trx('ob_tenant_suspensions').insert({
      tenantId,
      suspendedBy: authenticatedUserId,
      suspendedAt: new Date(),
      reason: 'Test',
    });
  /** What the system admin's button does, with its audit and its replay. */
  const reactivate = () =>
    app.get(SystemCompanySuspensionService, { strict: false }).reactivate(
      { userId: authenticatedUserId!, email: 'kk@kk.com', ip: '127.0.0.1' },
      {
        companyId: String(tenantId),
        organizationId: orgainzationId,
        body: { reason: 'Test', confirm: companyName },
      },
    );
  const heldRows = (): Promise<any[]> =>
    knex('ob_held_webhooks').where({ tenantId }).orderBy('id');
  /** One job of the worker, run here so a test decides when. */
  const replay = async () => {
    const worker = await app.resolve(HeldWebhooksProcessor, undefined, {
      strict: false,
    });
    await worker.process({
      name: OB_HELD_WEBHOOKS_REPLAY_JOB,
      data: { tenantId },
    } as any);
  };
  /** What the company recorded for these events, in the order it did. */
  const recorded = async (...ids: string[]) => {
    const prefix = process.env.TENANT_DB_NAME_PERFIX ?? 'bigcapital_tenant_';
    const [rows] = await knex.raw(
      `SELECT PROVIDER_EVENT_ID AS eventId, RESULT AS result
        FROM \`${prefix}${orgainzationId}\`.OB_PAYMENT_EVENTS
        WHERE PROVIDER_EVENT_ID IN (${ids.map(() => '?').join()}) ORDER BY ID`,
      ids,
    );
    return rows.map((r: any) => [r.eventId, r.result]);
  };
  const expectOnePayment = async (
    { invoiceId, intent }: Awaited<ReturnType<typeof openCheckout>>,
    amount: number,
  ) => {
    const { status, payment_received_id: paymentId } = await intent();
    expect([status, typeof paymentId]).toEqual(['succeeded', 'number']);
    const legs = await fetchLegs('PaymentReceive', paymentId);
    expectBalanced(legs);
    expect(legs.reduce((sum, leg) => sum + leg.debit.amount, 0)).toBe(amount);
    expect(await dueAmount(invoiceId)).toBe(0);
    const list = await authed(
      api().get(`/sale-invoices/${invoiceId}/payments`),
    ).expect(200);
    expect(list.body.data ?? list.body).toHaveLength(1);
  };

  beforeAll(async () => {
    knex = app.get<Knex>(SystemKnexConnection, { strict: false });
    queue = app.get<Queue>(getQueueToken(OB_HELD_WEBHOOKS_QUEUE), {
      strict: false,
    });
    const tenant = await knex('tenants')
      .where({ organizationId: orgainzationId })
      .first();
    tenantId = Number(tenant.id);
    companyName = (await knex('tenants_metadata').where({ tenantId }).first())
      .name;
    currency = await getBaseCurrency();
    customerId = (
      await post('/customers', {
        displayName: `Held ${faker.string.uuid()}`,
        customerType: 'business',
        currencyCode: currency,
      })
    ).id;
    itemId = (
      await post('/items', {
        name: `Held ${faker.string.uuid()}`,
        type: 'service',
        sellable: true,
        purchasable: true,
        sellAccountId: 1026,
        costAccountId: 1019,
        sellPrice: 100,
        costPrice: 50,
      })
    ).id;
  });

  // The other suites share this company and this queue.
  const clean = async () => {
    jest.restoreAllMocks();
    await knex('ob_tenant_suspensions').where({ tenantId }).del();
    await knex('ob_held_webhooks').where({ tenantId }).del();
    await queue.resume();
  };
  beforeEach(clean);
  afterEach(clean);

  it('posts a payment made while suspended once, after the reactivation', async () => {
    const checkout = await openCheckout(120);
    const paid = checkout.event('payment.succeeded');
    await suspend();

    expect(await deliver(paid)).toBe('held');
    const again = await Promise.all([1, 2, 3, 4].map(() => deliver(paid)));
    expect(new Set(again)).toEqual(new Set(['held']));
    expect(await heldRows()).toMatchObject([
      { source: 'payments:test', eventId: paid.id, status: 'waiting' },
    ]);
    expect(await recorded(paid.id)).toEqual([]);

    // The answer says nothing about what was held.
    expect(await reactivate()).toEqual({ id: tenantId, suspension: null });
    for (let i = 0; i < 100 && (await heldRows()).length; i++) await sleep(200);
    expect(await heldRows()).toEqual([]);

    await expectOnePayment(checkout, 120);
    expect(await deliver(paid)).toBe('duplicate');
    expect(await heldRows()).toEqual([]);
    await expectOnePayment(checkout, 120);
  });

  it('keeps a failed event, and lets no live event overtake it', async () => {
    const checkout = await openCheckout(130);
    const declined = checkout.event('payment.failed', 60);
    const paid = checkout.event('payment.succeeded');
    await queue.pause();
    await suspend();
    expect(await deliver(declined)).toBe('held');
    await reactivate();

    // Can't be applied for now.
    await knex('ob_held_webhooks')
      .where({ eventId: declined.id })
      .update({ source: 'unavailable' });
    await replay();
    const [failed] = await heldRows();
    expect(failed).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'Error',
    });
    expect(new Date(failed.nextAttemptAt).getTime()).toBeGreaterThan(
      Date.now(),
    );

    // Not suspended any more, but the payment has an older event waiting.
    expect(await deliver(paid)).toBe('held');
    await replay();
    expect((await heldRows()).map((r) => r.eventId)).toEqual([
      declined.id,
      paid.id,
    ]);
    expect(await recorded(declined.id, paid.id)).toEqual([]);

    // Another payment doesn't wait for it.
    const other = await openCheckout(10);
    expect(await deliver(other.event('payment.succeeded'))).toBe('posted');

    await knex('ob_held_webhooks')
      .where({ eventId: declined.id })
      .update({ source: 'payments:test' });
    // Reactivating is safe to repeat, and makes failed events due at once.
    await reactivate();
    await replay();
    expect(await heldRows()).toEqual([]);
    const order = await recorded(declined.id, paid.id);
    expect(order.map(([id]: string[]) => id)).toEqual([declined.id, paid.id]);
    expect(order[1][1]).toBe('posted');
    await expectOnePayment(checkout, 130);
  });

  it('posts once when it stops between posting and deleting the event', async () => {
    const checkout = await openCheckout(140);
    const paid = checkout.event('payment.succeeded');
    await queue.pause();
    await suspend();
    expect(await deliver(paid)).toBe('held');
    await reactivate();

    jest
      .spyOn(HeldWebhooksService.prototype, 'remove')
      .mockRejectedValueOnce(new Error('stopped'));
    await expect(replay()).rejects.toThrow('stopped');
    expect(await heldRows()).toHaveLength(1);
    await expectOnePayment(checkout, 140);

    await replay();
    expect(await heldRows()).toEqual([]);
    await expectOnePayment(checkout, 140);
  });

  it('two replays at the same time post once', async () => {
    const checkout = await openCheckout(150);
    await queue.pause();
    await suspend();
    expect(await deliver(checkout.event('payment.succeeded'))).toBe('held');
    await reactivate();
    await Promise.all([replay(), replay()]);
    await replay();
    expect(await heldRows()).toEqual([]);
    await expectOnePayment(checkout, 150);
  });

  it('waits for a suspension that is being stored, then holds', async () => {
    const checkout = await openCheckout(160);
    const paid = checkout.event('payment.succeeded');
    await queue.pause();
    const trx = await knex.transaction();
    let result: Promise<string>;
    try {
      await trx('tenants').where({ id: tenantId }).forUpdate();
      let answered = false;
      result = deliver(paid).finally(() => (answered = true));
      await sleep(1000);
      expect(answered).toBe(false);
      await suspend(trx);
      await trx.commit();
    } catch (error) {
      await trx.rollback();
      throw error;
    }
    expect(await result).toBe('held');
    expect(await recorded(paid.id)).toEqual([]);
  });

  it('posts a held invoice checkout of the old Stripe webhook once', async () => {
    const invoiceId = await createInvoice(170);
    const id = faker.string.alphanumeric(16);
    await queue.pause();
    await suspend();
    await emitCheckout(invoiceId, 170, new Date().toISOString(), id);
    await emitCheckout(invoiceId, 170, new Date().toISOString(), id);
    expect(await heldRows()).toMatchObject([{ source: 'stripe_checkout' }]);
    await reactivate();
    expect(await dueAmount(invoiceId)).toBe(170);

    jest
      .spyOn(HeldWebhooksService.prototype, 'remove')
      .mockRejectedValueOnce(new Error('stopped'));
    await expect(replay()).rejects.toThrow('stopped');
    await replay();
    expect(await heldRows()).toEqual([]);
    expect(await dueAmount(invoiceId)).toBe(0);
    const { body } = await authed(
      api().get(`/sale-invoices/${invoiceId}/payments`),
    ).expect(200);
    const payments = body.data ?? body;
    expect(payments).toHaveLength(1);
    expectBalanced(
      await fetchLegs(
        'PaymentReceive',
        payments[0].payment_receive_id ?? payments[0].id,
      ),
    );
  });

  /** Closed books or a lock, and back to how the other tests need it. */
  const withLock = async (
    [setPath, setBody]: [string, object],
    [clearPath, clearBody]: [string, object] | [string],
    run: () => Promise<void>,
  ) => {
    await authed(api().put(setPath)).send(setBody).expect(200);
    try {
      await run();
    } finally {
      await (
        clearBody
          ? authed(api().put(clearPath)).send(clearBody)
          : authed(api().delete(clearPath))
      ).expect(200);
    }
  };
  /** A transaction in the ledger: its days and totals, the same on both bases. */
  const ledger = async (referenceType: string, referenceId: number) => {
    const prefix = process.env.TENANT_DB_NAME_PERFIX ?? 'bigcapital_tenant_';
    const [rows] = await knex.raw(
      `SELECT DATE_FORMAT(DATE, '%Y-%m-%d') AS day, CREDIT AS credit, DEBIT AS debit, BASIS AS basis
        FROM \`${prefix}${orgainzationId}\`.ACCOUNTS_TRANSACTIONS
        WHERE REFERENCE_TYPE = ? AND REFERENCE_ID = ?`,
      [referenceType, referenceId],
    );
    const on = (basis: string) => {
      // A row without a basis counts on both.
      const own = rows.filter((row: any) => (row.basis ?? basis) === basis);
      const sum = (key: string) =>
        own.reduce((total: number, row: any) => total + Number(row[key]), 0);
      return {
        days: [...new Set(own.map((row: any) => row.day))],
        debit: sum('debit'),
        credit: sum('credit'),
      };
    };
    expect(on('cash')).toEqual(on('accrual'));
    return on('accrual');
  };
  const PAID_AT = '2026-03-30T16:00:00.000Z';
  const REFUNDED_AT = '2026-04-03T16:00:00.000Z';

  it.each([
    ['part of it', 80],
    ['all of it', 200],
  ])('applies a held payment and then its refund of %s', async (_n, back) => {
    const checkout = await openCheckout(200);
    const paid = {
      ...checkout.event('payment.succeeded'),
      paidAt: PAID_AT,
    };
    const refunded = {
      ...checkout.event('refund.succeeded'),
      paidAt: REFUNDED_AT,
      amountMinor: back * 100,
      refundId: `tr_${faker.string.alphanumeric(16)}`,
    };
    await queue.pause();
    await suspend();
    // Delivered in the wrong order.
    expect(await deliver(refunded)).toBe('held');
    expect(await deliver(paid)).toBe('held');
    await reactivate();
    expect(await dueAmount(checkout.invoiceId)).toBe(200);
    await replay();
    expect(await heldRows()).toEqual([]);
    const order = await recorded(paid.id, refunded.id);
    expect(order.map(([id]: string[]) => id)).toEqual([paid.id, refunded.id]);
    expect(order[0][1]).toBe('posted');
    expect(await dueAmount(checkout.invoiceId)).toBe(back);

    const { id, status, payment_received_id } = await checkout.intent();
    const payment = await ledger('PaymentReceive', payment_received_id);
    if (back === 200) {
      // The payment is voided: its rows and their reversal. The void reverses on
      // the payment's own day (03-30 in the company's time zone), not the refund's.
      expect(status).toBe('refunded');
      expect(payment).toEqual({
        days: ['2026-03-30'],
        debit: 400,
        credit: 400,
      });
    } else {
      expect(payment).toEqual({
        days: ['2026-03-30'],
        debit: 200,
        credit: 200,
      });
      const prefix = process.env.TENANT_DB_NAME_PERFIX ?? 'bigcapital_tenant_';
      const [[row]] = await knex.raw(
        `SELECT ID AS id FROM \`${prefix}${orgainzationId}\`.OB_PAYMENT_REFUNDS
          WHERE INTENT_ID = ?`,
        [id],
      );
      expect(await ledger('ObPaymentRefund', row.id)).toEqual({
        days: ['2026-04-03'],
        debit: back,
        credit: back,
      });
    }
    // Again: nothing changes.
    expect(await deliver(paid)).toBe('duplicate');
    expect(await deliver(refunded)).toBe('duplicate');
    expect(await dueAmount(checkout.invoiceId)).toBe(back);
  });

  it('posts a held payment after the closing date when the books are closed', async () => {
    const checkout = await openCheckout(210);
    const paid = {
      ...checkout.event('payment.succeeded'),
      paidAt: PAID_AT,
    };
    await queue.pause();
    await suspend();
    expect(await deliver(paid)).toBe('held');
    await reactivate();
    await withLock(
      ['/closing-date', { closingDate: '2026-03-31', mode: 'warn' }],
      ['/closing-date'],
      replay,
    );
    expect(await heldRows()).toEqual([]);
    await expectOnePayment(checkout, 210);
    const { payment_received_id } = await checkout.intent();
    expect(await ledger('PaymentReceive', payment_received_id)).toEqual({
      days: ['2026-04-01'],
      debit: 210,
      credit: 210,
    });
  });

  it('keeps a held payment failed while the books are closed through today, then posts it once', async () => {
    const checkout = await openCheckout(230);
    const paid = checkout.event('payment.succeeded');
    const { timezone } = await knex('tenants_metadata')
      .where({ tenantId })
      .first();
    const today = moment.tz(new Date(), timezone).format('YYYY-MM-DD');
    const tomorrow = moment(today).add(1, 'day').format('YYYY-MM-DD');
    await queue.pause();
    await suspend();
    expect(await deliver(paid)).toBe('held');
    await reactivate();

    // Closed through today, and then through a later day: no open day yet.
    for (const [closingDate, attempts] of [
      [today, 1],
      [tomorrow, 2],
    ] as const) {
      await withLock(
        ['/closing-date', { closingDate, mode: 'warn' }],
        ['/closing-date'],
        async () => {
          await held().retryNow(tenantId);
          await replay();
        },
      );
      const [failed] = await heldRows();
      expect(failed).toMatchObject({
        eventId: paid.id,
        status: 'failed',
        attempts,
        lastError: 'BOOKS_CLOSED_THROUGH_TODAY',
      });
      // Nothing is posted, not even on a later day.
      expect(await recorded(paid.id)).toEqual([]);
      expect(await dueAmount(checkout.invoiceId)).toBe(230);
      expect((await checkout.intent()).payment_received_id).toBeFalsy();
    }

    // The day is open now: the retry posts it, once, on the day it was paid.
    await held().retryNow(tenantId);
    await replay();
    await replay();
    expect(await heldRows()).toEqual([]);
    expect(await recorded(paid.id)).toEqual([[paid.id, 'posted']]);
    await expectOnePayment(checkout, 230);
    const { payment_received_id } = await checkout.intent();
    expect(await ledger('PaymentReceive', payment_received_id)).toEqual({
      days: [today],
      debit: 230,
      credit: 230,
    });
    expect(await deliver(paid)).toBe('duplicate');
    expect(await dueAmount(checkout.invoiceId)).toBe(0);
  });

  /** Today and the days around it, in the company's time zone. */
  const dayFromToday = async (days: number) => {
    const { timezone } = await knex('tenants_metadata')
      .where({ tenantId })
      .first();
    const today = moment.tz(new Date(), timezone).format('YYYY-MM-DD');
    return moment(today).add(days, 'day').format('YYYY-MM-DD');
  };
  const closedThrough = (closingDate: string, run: () => Promise<void>) =>
    withLock(
      ['/closing-date', { closingDate, mode: 'warn' }],
      ['/closing-date'],
      run,
    );
  /** Retries now, and expects that the only held event still waits. */
  const expectWaits = async (lastError: string, attempts: number) => {
    await held().retryNow(tenantId);
    await replay();
    expect(await heldRows()).toMatchObject([
      { status: 'failed', attempts, lastError },
    ]);
  };
  const retry = async () => {
    await held().retryNow(tenantId);
    await replay();
    await replay();
    expect(await heldRows()).toEqual([]);
  };
  const refundsOf = async (intentId: number): Promise<any[]> => {
    const prefix = process.env.TENANT_DB_NAME_PERFIX ?? 'bigcapital_tenant_';
    const [rows] = await knex.raw(
      `SELECT ID AS id FROM \`${prefix}${orgainzationId}\`.OB_PAYMENT_REFUNDS
        WHERE INTENT_ID = ?`,
      [intentId],
    );
    return rows;
  };
  const refundOf = (
    checkout: Awaited<ReturnType<typeof openCheckout>>,
    amount: number,
  ) => ({
    ...checkout.event('refund.succeeded'),
    amountMinor: amount * 100,
    refundId: `tr_${faker.string.alphanumeric(16)}`,
  });

  it.each([
    ['part of it', 90],
    ['all of it', 250],
  ])(
    'keeps a held refund of %s failed while the books are closed through today, then posts it once',
    async (_name, back) => {
      const today = await dayFromToday(0);
      const checkout = await openCheckout(250);
      expect(await deliver(checkout.event('payment.succeeded'))).toBe('posted');
      const refunded = refundOf(checkout, back);
      await queue.pause();
      await suspend();
      expect(await deliver(refunded)).toBe('held');
      await reactivate();

      await closedThrough(today, () =>
        expectWaits('BOOKS_CLOSED_THROUGH_TODAY', 1),
      );
      const { id, payment_received_id } = await checkout.intent();
      expect(await recorded(refunded.id)).toEqual([]);
      expect(await refundsOf(id)).toEqual([]);
      expect(await dueAmount(checkout.invoiceId)).toBe(0);

      await retry();
      expect(await recorded(refunded.id)).toEqual([[refunded.id, 'posted']]);
      expect(await dueAmount(checkout.invoiceId)).toBe(back);
      const [refund, ...more] = await refundsOf(id);
      expect(more).toEqual([]);
      const total = back === 250 ? 500 : back;
      expect(
        back === 250
          ? await ledger('PaymentReceive', payment_received_id)
          : await ledger('ObPaymentRefund', refund.id),
      ).toEqual({ days: [today], debit: total, credit: total });
    },
  );

  it.each([
    ['part of it', 90],
    ['all of it', 260],
  ])(
    'keeps a held refund of %s until the day its payment is dated',
    async (_name, back) => {
      const today = await dayFromToday(0);
      const tomorrow = await dayFromToday(1);
      const checkout = await openCheckout(260);
      // A live payment moves to the first day after the closing date.
      await closedThrough(today, async () => {
        expect(await deliver(checkout.event('payment.succeeded'))).toBe(
          'posted',
        );
      });
      const { id, payment_received_id } = await checkout.intent();
      const paid = { days: [tomorrow], debit: 260, credit: 260 };
      expect(await ledger('PaymentReceive', payment_received_id)).toEqual(paid);

      const refunded = refundOf(checkout, back);
      await queue.pause();
      await suspend();
      expect(await deliver(refunded)).toBe('held');
      await reactivate();
      // The books are open now, but the refund can't go before its payment.
      await expectWaits('PAYMENT_DATED_IN_FUTURE', 1);
      expect(await recorded(refunded.id)).toEqual([]);
      expect(await refundsOf(id)).toEqual([]);
      expect(await ledger('PaymentReceive', payment_received_id)).toEqual(paid);
      expect(await dueAmount(checkout.invoiceId)).toBe(0);
    },
  );

  it('keeps a held invoice checkout failed while the books are closed through today, then posts it once', async () => {
    const today = await dayFromToday(0);
    const invoiceId = await createInvoice(270);
    await queue.pause();
    await suspend();
    await emitCheckout(invoiceId, 270, new Date().toISOString());
    await reactivate();
    await closedThrough(today, () =>
      expectWaits('BOOKS_CLOSED_THROUGH_TODAY', 1),
    );
    await withLock(
      [
        '/transactions-locking/lock',
        { module: 'sales', lockToDate: today, reason: 'Test' },
      ],
      [
        '/transactions-locking/cancel-lock',
        { module: 'sales', reason: 'Test' },
      ],
      () => expectWaits('BOOKS_CLOSED_THROUGH_TODAY', 2),
    );
    expect(await dueAmount(invoiceId)).toBe(270);

    await retry();
    expect(await dueAmount(invoiceId)).toBe(0);
    const { body } = await authed(
      api().get(`/sale-invoices/${invoiceId}/payments`),
    ).expect(200);
    const payments = body.data ?? body;
    expect(payments).toHaveLength(1);
    const paymentId = payments[0].payment_receive_id ?? payments[0].id;
    expect(await ledger('PaymentReceive', paymentId)).toEqual({
      days: [today],
      debit: 270,
      credit: 270,
    });
  });

  it('posts held notices today when an open period of the closing date has today', async () => {
    const today = await dayFromToday(0);
    const checkout = await openCheckout(280);
    const invoiceId = await createInvoice(290);
    const paid = checkout.event('payment.succeeded', 1);
    const refunded = refundOf(checkout, 100);
    await queue.pause();
    await suspend();
    expect(await deliver(paid)).toBe('held');
    expect(await deliver(refunded)).toBe('held');
    await emitCheckout(invoiceId, 290, new Date().toISOString());
    await reactivate();
    await closedThrough(await dayFromToday(10), async () => {
      await authed(api().put('/transactions-locking/unlock-partial'))
        .send({
          module: 'all',
          unlockFromDate: today,
          unlockToDate: today,
          reason: 'Test',
        })
        .expect(200);
      await retry();
    });
    expect(await recorded(paid.id, refunded.id)).toEqual([
      [paid.id, 'posted'],
      [refunded.id, 'posted'],
    ]);
    const { id, payment_received_id } = await checkout.intent();
    expect((await ledger('PaymentReceive', payment_received_id)).days).toEqual([
      today,
    ]);
    const [refund] = await refundsOf(id);
    expect(await ledger('ObPaymentRefund', refund.id)).toEqual({
      days: [today],
      debit: 100,
      credit: 100,
    });
    expect(await dueAmount(invoiceId)).toBe(0);
  });

  it('posts a held invoice checkout after a lock on sales', async () => {
    const invoiceId = await createInvoice(220);
    await queue.pause();
    await suspend();
    await emitCheckout(invoiceId, 220, PAID_AT);
    await reactivate();
    await withLock(
      [
        '/transactions-locking/lock',
        { module: 'sales', lockToDate: '2026-03-31', reason: 'Test' },
      ],
      [
        '/transactions-locking/cancel-lock',
        { module: 'sales', reason: 'Test' },
      ],
      replay,
    );
    expect(await heldRows()).toEqual([]);
    expect(await dueAmount(invoiceId)).toBe(0);
    const { body } = await authed(
      api().get(`/sale-invoices/${invoiceId}/payments`),
    ).expect(200);
    const payments = body.data ?? body;
    expect(payments).toHaveLength(1);
    const paymentId = payments[0].payment_receive_id ?? payments[0].id;
    expect(await ledger('PaymentReceive', paymentId)).toEqual({
      days: ['2026-04-01'],
      debit: 220,
      credit: 220,
    });
  });

  it('counts the events that wait and fail, for the operator', async () => {
    const checkout = await openCheckout(230);
    await queue.pause();
    await suspend();
    await deliver(checkout.event('payment.failed', 60));
    await deliver(checkout.event('payment.succeeded'));
    const counts = async () =>
      (await held().countByTenant()).get(tenantId) ?? null;
    expect(await counts()).toEqual({ waiting: 2, failed: 0 });
    await held().recordFailure((await heldRows())[0], new Error('x'));
    expect(await counts()).toEqual({ waiting: 1, failed: 1 });
    await reactivate();
    await replay();
    expect(await counts()).toBeNull();
  });

  it('makes failed events due while one of them is deleted', async () => {
    const checkout = await openCheckout(240);
    await queue.pause();
    await suspend();
    await deliver(checkout.event('payment.failed'));
    const [row] = await heldRows();
    await held().recordFailure(row, new Error('x'));

    // `remove`, stopped after it locked the row and before its index entries.
    const trx = await knex.transaction();
    let retried: Promise<void>;
    try {
      await trx('ob_held_webhooks')
        .select('id')
        .where({ id: row.id })
        .forUpdate();
      retried = held().retryNow(tenantId);
      retried.catch(() => undefined);
      await sleep(1000);
      await trx('ob_held_webhooks').where({ id: row.id }).del();
      await trx.commit();
    } catch (error) {
      await trx.rollback();
      throw error;
    }
    await retried;
    expect(await heldRows()).toEqual([]);
  });

  it('the migration completes a run that stopped, and can run again', async () => {
    const config = app.get<Knex.Config>(SystemKnexConnectionConfigure, {
      strict: false,
    });
    const database = `ob_held_${faker.string.alphanumeric(10).toLowerCase()}`;
    // Quoted here: a `??` binding goes through the name mapper.
    await knex.raw(`CREATE DATABASE \`${database}\``);
    const connection = config.connection as Knex.MySqlConnectionConfig;
    const scratch = knexFactory({
      ...config,
      // Knex hides the password, so a spread leaves it out.
      connection: { ...connection, password: connection.password, database },
    });
    const shape = async () => {
      const [rows] = await scratch.raw('SHOW CREATE TABLE OB_HELD_WEBHOOKS');
      return rows[0]['Create Table'] as string;
    };
    try {
      await scratch.schema.createTable('tenants', (t) => {
        t.bigIncrements();
      });
      await migration.up(scratch);
      const full = await shape();
      expect(full).toMatch(/UNIQUE KEY .*SOURCE.*EVENT_ID/i);
      expect(full).toMatch(/FOREIGN KEY .*TENANT_ID.* ON DELETE CASCADE/i);

      await scratch('tenants').insert({ id: 1 });
      await scratch('ob_held_webhooks').insert({
        tenantId: 1,
        source: 's',
        eventId: 'e',
        orderKey: 'o',
        payload: '{}',
        occurredAt: new Date(),
        receivedAt: new Date(),
      });
      await migration.up(scratch);
      expect(await shape()).toBe(
        full.replace(/(ENGINE=InnoDB)/, '$1 AUTO_INCREMENT=2'),
      );

      // As after a run that stopped right after it created the table.
      await scratch.raw(
        'ALTER TABLE OB_HELD_WEBHOOKS DROP FOREIGN KEY OB_HELD_WEBHOOKS_TENANT_ID_FOREIGN',
      );
      await scratch.raw(
        'ALTER TABLE OB_HELD_WEBHOOKS DROP INDEX OB_HELD_WEBHOOKS_EVENT, DROP INDEX OB_HELD_WEBHOOKS_ORDER',
      );
      await migration.up(scratch);
      const repaired = await shape();
      for (const part of [
        /UNIQUE KEY .*SOURCE.*EVENT_ID/i,
        /KEY .*TENANT_ID.*ORDER_KEY/i,
        /FOREIGN KEY .*TENANT_ID.* ON DELETE CASCADE/i,
      ]) {
        expect(repaired).toMatch(part);
      }
      expect(await scratch('ob_held_webhooks')).toHaveLength(1);

      await migration.down(scratch);
      await migration.down(scratch);
    } finally {
      await scratch.destroy();
      await knex.raw(`DROP DATABASE \`${database}\``);
    }
  });
});
