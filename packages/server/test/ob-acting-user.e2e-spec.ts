// Evenbooks: which user background work of a company runs as. An owner's second
// company is only linked through `user_tenants`: `users.tenant_id` stays on the
// first one. The test provider must be on before the app boots.
process.env.OB_PAYMENTS_TEST_PROVIDER = 'true';
process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '1000';

import request = require('supertest');
import { randomBytes } from 'crypto';
import { faker } from '@faker-js/faker';
import knexFactory, { Knex } from 'knex';
import { Type } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import {
  SystemKnexConnection,
  SystemKnexConnectionConfigure,
} from '../src/modules/System/SystemDB/SystemDB.constants';
import { TenantModel } from '../src/modules/System/models/TenantModel';
import { ActingUserService } from '../src/modules/ob/ActingUser/ActingUser.service';
import { HeldWebhookApplyService } from '../src/modules/ob/HeldWebhooks/HeldWebhookApply.service';
import { PaymentSettlementService } from '../src/modules/ob/Payments/PaymentSettlement.service';
import { ScanRecurringInvoices } from '../src/modules/RecurringInvoices/services/ScanRecurringInvoices.service';
import { RecurringInvoicesQueue } from '../src/modules/RecurringInvoices/services/RecurringInvoicesQueue.service';
import { ScanRecurringJournals } from '../src/modules/EE/RecurringJournals/services/ScanRecurringJournals.service';
import { RecurringJournalsQueue } from '../src/modules/EE/RecurringJournals/services/RecurringJournalsQueue.service';
import { StripeWebhooksSubscriber } from '../src/modules/StripePayment/subscribers/StripeWebhooksSubscriber';
import {
  app,
  authenticatedUserId,
  AuthorizationHeader,
  orgainzationId,
} from './init-app-test';

const PASSWORD = 'Acting-user-pass-1';
const http = () => request(app.getHttpServer());
const knex = () => app.get<Knex>(SystemKnexConnection);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('The user a company acts as (e2e)', () => {
  let second: TenantModel;
  let secondKnex: Knex;
  let ownerId: number;
  let customerId: number;
  let itemId: number;

  const inSecond = (req: request.Test) =>
    req
      .set('Authorization', AuthorizationHeader)
      .set('organization-id', second.organizationId);
  const post = async (path: string, body: object = {}) => {
    const res = await inSecond(http().post(path)).send(body);
    expect([path, res.status < 300]).toEqual([path, true]);
    return res.body;
  };
  /** A table of the second company's own database. */
  const table = (name: string) => secondKnex(name);
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    const cls = app.get(ClsService);
    return cls.run(async () => {
      await cls.resolveProxyProviders();
      return fn();
    });
  };

  /** These services are created per request. */
  const resolve = <T>(service: Type<T>): Promise<T> =>
    app.resolve(service, undefined, { strict: false });

  /** Everything that acts as a user of a company picks the same one. */
  const actingUser = async (tenant: TenantModel) => {
    const userId = () => app.get(ClsService).get<number>('userId');
    const settlement = await run(async () => {
      const service = await resolve(PaymentSettlementService);
      await service.actAsOrganizationOwner(tenant);
      expect(app.get(ClsService).get('organizationId')).toBe(
        tenant.organizationId,
      );
      return userId();
    });
    const stripe = await run(async () => {
      const service = await resolve(StripeWebhooksSubscriber);
      await service.actAsActiveUser(tenant);
      return userId();
    });
    expect(stripe).toBe(settlement);
    return settlement;
  };
  /** The user the recurring invoices and journals scans queue a company with. */
  const recurringUsers = async (tenant: TenantModel) => {
    const scans = [
      [ScanRecurringInvoices, RecurringInvoicesQueue],
      [ScanRecurringJournals, RecurringJournalsQueue],
    ] as [Type<{ scan(): Promise<void> }>, Type<any>][];
    const users: number[][] = [];
    for (const [scan, queue] of scans) {
      const enqueue = jest
        .spyOn(app.get(queue, { strict: false }), 'enqueueTenant')
        .mockResolvedValue(undefined);
      try {
        const service = await resolve(scan);
        await run(() => service.scan());
        users.push(
          enqueue.mock.calls
            .map(([job]: any[]) => job)
            .filter((job) => job.organizationId === tenant.organizationId)
            .map((job) => Number(job.userId)),
        );
      } finally {
        enqueue.mockRestore();
      }
    }
    return users;
  };
  const invite = async () => {
    const email = `acting-${faker.string.alphanumeric(12).toLowerCase()}@example.com`;
    await inSecond(http().patch('/invite'))
      .send({ email, roleId: 2 })
      .expect(200);
    const user = await knex()('users').where({ email }).first();
    return Number(user.id);
  };
  const joinedMember = async () => {
    const id = await invite();
    const { token } = await knex()('user_invites')
      .where({ userId: id })
      .first();
    await http()
      .post(`/invite/accept/${token}`)
      .send({ firstName: 'New', lastName: 'Member', password: PASSWORD })
      .expect(201);
    return id;
  };
  const clearOthers = async () => {
    const others = await table('users').whereNot({ systemUserId: ownerId });
    const ids = others.map((user: any) => user.systemUserId);
    await knex()('user_invites').whereIn('userId', ids).delete();
    await knex()('user_tenants').whereIn('userId', ids).delete();
    await knex()('users').whereIn('id', ids).delete();
    await table('users').whereNot({ systemUserId: ownerId }).delete();
  };
  /** The owner can't act in this company while `fn` runs. */
  const withoutOwner = async (fn: () => Promise<void>) => {
    const owner = () => table('users').where({ systemUserId: ownerId });
    await owner().update({ active: false });
    try {
      await fn();
    } finally {
      await owner().update({ active: true });
    }
  };

  const openCheckout = async () => {
    const invoice = await post('/sale-invoices', {
      customerId,
      invoiceDate: '2026-01-10',
      dueDate: '2026-02-10',
      invoiceNo: `ACT-${faker.string.uuid()}`,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 1, rate: 120 }],
    });
    const { token } = await post(`/ob/invoices/${invoice.id}/share-link`);
    const res = await http()
      .post(`/ob/public/invoices/${token}/pay`)
      .send({ amount: '120', method: 'card' })
      .expect(200);
    const providerRef: string = res.body.redirect_url.split('/pay/test/')[1];
    return { invoiceId: Number(invoice.id), providerRef };
  };
  /** The invoice is paid by one balanced payment that the owner recorded. */
  const expectPaid = async (invoiceId: number) => {
    const res = await inSecond(http().get(`/sale-invoices/${invoiceId}`));
    const invoice = res.body.data ?? res.body;
    expect(invoice).toMatchObject({ due_amount: 0, is_fully_paid: true });

    const entries = await table('payment_receives_entries').where({
      invoiceId,
    });
    expect(entries).toHaveLength(1);
    const payment = await table('payment_receives')
      .where({ id: entries[0].paymentReceiveId })
      .first();
    const audit = await table('audit_logs')
      .join('users', 'users.systemUserId', 'audit_logs.userId')
      .where({ action: 'online_payment_received', subjectId: payment.id })
      .select('audit_logs.userId');
    expect(audit.map((row) => row.userId)).toEqual([ownerId]);
    const legs = await table('accounts_transactions').where({
      referenceType: 'PaymentReceive',
      referenceId: payment.id,
    });
    // The ledger has its own legs for each accounting basis.
    for (const basis of ['accrual', 'cash']) {
      const own = legs.filter((leg: any) => leg.basis === basis);
      const sum = (side: string) =>
        own.reduce((total: number, leg: any) => total + Number(leg[side]), 0);
      expect([basis, sum('credit'), sum('debit')]).toEqual([basis, 120, 120]);
    }
    expect(legs.every((leg: any) => /^(accrual|cash)$/.test(leg.basis))).toBe(
      true,
    );
  };

  beforeAll(async () => {
    ownerId = Number(authenticatedUserId);
    const res = await http()
      .post('/workspaces')
      .set('Authorization', AuthorizationHeader)
      .send({
        name: 'Acting User Second Company',
        baseCurrency: 'USD',
        location: 'US',
        language: 'en',
        fiscalYear: 'january',
        timezone: 'America/New_York',
      })
      .expect(200);
    const { organization_id: organizationId, job_id: jobId } = res.body;
    for (let i = 0; i < 150; i++) {
      const { body } = await http()
        .get(`/workspaces/build/${jobId}`)
        .set('Authorization', AuthorizationHeader)
        .expect(200);
      if (body.is_failed) throw new Error('The company was not built.');
      if (body.is_completed) break;
      await sleep(2000);
    }
    second = await TenantModel.query(knex()).findOne({ organizationId });
    const config = app.get(SystemKnexConnectionConfigure);
    secondKnex = knexFactory({
      ...config,
      connection: {
        ...config.connection,
        // knex hides the password of a config it has used.
        password: config.connection.password,
        database: `${process.env.TENANT_DB_NAME_PERFIX}${organizationId}`,
      },
    });
    const customer = await post('/customers', {
      displayName: 'Acting User Customer',
      customerType: 'business',
      currencyCode: 'USD',
    });
    customerId = customer.id;
    const item = await post('/items', {
      name: 'Acting User Service',
      type: 'service',
      sellable: true,
      purchasable: false,
      sellAccountId: 1026,
      sellPrice: 120,
    });
    itemId = item.id;
  }, 600_000);

  afterAll(() => secondKnex?.destroy());
  beforeEach(clearOthers);

  it.each([
    ['no invitations', async () => undefined],
    ['a pending invitation', invite],
    ['an accepted member', joinedMember],
  ])('posts an online payment of a second company with %s', async (_n, add) => {
    await add();
    expect(await actingUser(second)).toBe(ownerId);

    const { invoiceId, providerRef } = await openCheckout();
    const paid = await http()
      .post(`/ob/payments/test-checkout/${providerRef}/approve`)
      .send({});
    expect(paid.body).toMatchObject({ status: 'succeeded', result: 'posted' });
    await expectPaid(invoiceId);
  });

  it('applies a held payment of a second company', async () => {
    await invite();
    const { invoiceId, providerRef } = await openCheckout();
    const route = await knex()('ob_payment_routes')
      .where({ providerRef })
      .first();
    const paidAt = new Date().toISOString();
    const held = {
      source: 'payments:test',
      occurredAt: new Date(),
      payload: JSON.stringify({
        intentId: route.intentId,
        payloadSha256: randomBytes(32).toString('hex'),
        event: {
          eventId: `evt_${randomBytes(8).toString('hex')}`,
          type: 'payment.succeeded',
          providerRef,
          amountMinor: 12000,
          currency: 'USD',
          paidAt,
          method: 'card',
          feeMinor: null,
        },
      }),
    };
    await run(async () => {
      const service = await resolve(HeldWebhookApplyService);
      await service.apply(second, held as any);
    });
    await expectPaid(invoiceId);
  });

  it('acts as an active member when the owner cannot act', async () => {
    const inactive = await joinedMember();
    const member = await joinedMember();
    await invite();
    await knex()('users').where({ id: inactive }).update({ active: false });

    await withoutOwner(async () => {
      expect(await actingUser(second)).toBe(member);
      expect(await recurringUsers(second)).toEqual([[member], [member]]);
    });
  });

  it('acts as nobody when only an invited, inactive or removed user is left', async () => {
    await invite();
    const inactive = await joinedMember();
    await knex()('users').where({ id: inactive }).update({ active: false });
    // Left this company and still works in another: `tenant_id` stays.
    const removed = await joinedMember();
    const first = await TenantModel.query(knex()).findOne({
      organizationId: orgainzationId,
    });
    await knex()('user_tenants')
      .where({ userId: removed })
      .update({ tenantId: first.id });

    await withoutOwner(async () => {
      await expect(actingUser(second)).rejects.toThrow('no active user');
      const systemOwner = () => knex()('users').where({ id: ownerId });
      await systemOwner().update({ active: false });
      try {
        expect(await recurringUsers(second)).toEqual([[], []]);
      } finally {
        await systemOwner().update({ active: true });
      }
    });
    const service = await resolve(ActingUserService);
    const candidates = await service.candidates(second.id);
    expect(candidates.map((user) => user.id)).toEqual([ownerId]);
  });

  it('falls back to users.tenant_id for an account without a membership', async () => {
    const user = await joinedMember();
    await knex()('user_tenants').where({ userId: user }).delete();
    await withoutOwner(async () => {
      expect(await actingUser(second)).toBe(user);
      expect(await recurringUsers(second)).toEqual([[user], [user]]);
    });
  });

  it('still acts as the owner of the first company', async () => {
    const first = await TenantModel.query(knex()).findOne({
      organizationId: orgainzationId,
    });
    expect(await actingUser(first)).toBe(ownerId);
    expect(await recurringUsers(first)).toEqual([[ownerId], [ownerId]]);
    expect(await recurringUsers(second)).toEqual([[ownerId], [ownerId]]);
  });
});
