// Evenbooks: the public links of a suspended company, and who may open a payment link that is not
// shared. The test provider must be on before the app boots (init-app-test boots it in beforeAll).
process.env.OB_PAYMENTS_TEST_PROVIDER = 'true';
process.env.OB_PAYMENTS_TEST_WEBHOOK_SECRET =
  'suspended-e2e-test-provider-secret';

import { createHash, randomBytes } from 'crypto';
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { ChromiumlyTenancy } from '@/modules/ChromiumlyTenancy/ChromiumlyTenancy.service';
import { CreateInvoiceCheckoutSession } from '@/modules/PaymentLinks/CreateInvoiceCheckoutSession';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import {
  app,
  authenticatedUserId,
  AuthorizationHeader,
  orgainzationId,
} from './init-app-test';
import { getBaseCurrency } from './_utils/gl';

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

/** A request without a session, for a link. */
type Call = { method: 'get' | 'post'; path: string; body?: object };
const send = ({ method, path, body }: Call) =>
  method === 'get'
    ? api().get(path)
    : api()
        .post(path)
        .send(body ?? {});

describe('Evenbooks public links of a suspended company (e2e)', () => {
  const NAME = { name: 'Sam Customer' };
  const UNKNOWN = 'x'.repeat(43);
  let knex: Knex;
  let tenantId: number;
  let customerId: number;
  let itemId: number;

  const post = async (path: string, body: object = {}) => {
    const res = await authed(api().post(path)).send(body);
    expect([path, res.status < 300]).toEqual([path, true]);
    return res.body;
  };
  const createInvoice = async () =>
    (
      await post('/sale-invoices', {
        customerId,
        invoiceDate: '2026-01-10',
        dueDate: '2026-02-10',
        invoiceNo: `SUSP-${faker.string.uuid()}`,
        delivered: true,
        entries: [{ index: 1, itemId, quantity: 1, rate: 300 }],
      })
    ).id as number;
  const createEstimate = async () =>
    (
      await post('/sale-estimates', {
        customerId,
        estimateDate: '2026-01-05',
        expirationDate: '2099-02-05',
        estimateNumber: `SUSP-${faker.string.uuid()}`,
        delivered: true,
        entries: [{ index: 1, itemId, quantity: 1, rate: 100 }],
      })
    ).id as number;
  const paymentLink = async (publicity: string) => {
    const { link } = await post(
      `/sale-invoices/${await createInvoice()}/generate-link`,
      { publicity },
    );
    return link.split('/payment/')[1] as string;
  };

  const suspended = async <T>(run: () => Promise<T>): Promise<T> => {
    await knex('ob_tenant_suspensions').where({ tenantId }).del();
    await knex('ob_tenant_suspensions').insert({
      tenantId,
      suspendedBy: authenticatedUserId,
      suspendedAt: new Date(),
      reason: 'Test',
    });
    try {
      return await run();
    } finally {
      // The other suites share this company.
      await knex('ob_tenant_suspensions').where({ tenantId }).del();
    }
  };

  /**
   * Every call answers while suspended as for an unknown link, and works again
   * afterwards, which also shows that the refused call changed nothing.
   */
  const expectClosedWhileSuspended = async (
    calls: (token: string) => Call[],
    token: string,
  ) => {
    await suspended(async () => {
      const open = calls(token);
      const unknown = calls(UNKNOWN);
      for (let i = 0; i < open.length; i++) {
        const res = await send(open[i]);
        const same = await send(unknown[i]);
        expect([open[i].path, res.status]).toEqual([open[i].path, 404]);
        expect(same.status).toBe(404);
        expect(res.body.errors?.[0]?.type).toBe(same.body.errors?.[0]?.type);
        expect(res.text).not.toMatch(/suspend/i);
      }
    });
    for (const call of calls(token)) {
      const res = await send(call);
      expect([call.path, res.status, res.status < 300]).toEqual([
        call.path,
        res.status,
        true,
      ]);
    }
  };

  beforeAll(async () => {
    knex = app.get<Knex>(SystemKnexConnection, { strict: false });
    const tenant = await knex('tenants')
      .where({ organizationId: orgainzationId })
      .first();
    tenantId = Number(tenant.id);
    customerId = (
      await post('/customers', {
        displayName: `Suspended ${faker.string.uuid()}`,
        customerType: 'business',
        currencyCode: await getBaseCurrency(),
      })
    ).id;
    itemId = (
      await post('/items', {
        name: `Suspended ${faker.string.uuid()}`,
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

  beforeEach(() => {
    // CI has no Gotenberg and no Stripe account.
    jest
      .spyOn(ChromiumlyTenancy.prototype, 'convertHtmlContent')
      .mockResolvedValue(Buffer.from('%PDF-1.4'));
    jest
      .spyOn(
        CreateInvoiceCheckoutSession.prototype as any,
        'createCheckoutSession',
      )
      .mockResolvedValue({ id: 'cs_test', url: 'https://example.com' });
  });
  afterEach(() => jest.restoreAllMocks());

  it('closes the customer portal', async () => {
    const invoice = await createInvoice();
    const accepted = await createEstimate();
    const declined = await createEstimate();
    const { token } = await post(`/ob/customers/${customerId}/portal-link`);
    await expectClosedWhileSuspended((t) => {
      const base = `/ob/public/portal/${t}`;
      return [
        { method: 'get', path: base },
        {
          method: 'get',
          path: `${base}/statement/pdf?from=2026-01-01&to=2026-03-31`,
        },
        { method: 'get', path: `${base}/invoices/${invoice}` },
        { method: 'get', path: `${base}/invoices/${invoice}/pdf` },
        { method: 'post', path: `${base}/invoices/${invoice}/viewed` },
        {
          method: 'post',
          path: `${base}/invoices/${invoice}/pay`,
          body: { amount: '10.00', method: 'card' },
        },
        { method: 'get', path: `${base}/estimates/${accepted}` },
        {
          method: 'post',
          path: `${base}/estimates/${accepted}/accept`,
          body: NAME,
        },
        {
          method: 'post',
          path: `${base}/estimates/${declined}/decline`,
          body: NAME,
        },
      ];
    }, token);
  });

  it('closes a shared invoice', async () => {
    const { token } = await post(
      `/ob/invoices/${await createInvoice()}/share-link`,
    );
    await expectClosedWhileSuspended((t) => {
      const base = `/ob/public/invoices/${t}`;
      return [
        { method: 'get', path: base },
        { method: 'get', path: `${base}/pdf` },
        { method: 'post', path: `${base}/viewed` },
        {
          method: 'post',
          path: `${base}/pay`,
          body: { amount: '10.00', method: 'card' },
        },
      ];
    }, token);
  });

  it.each(['accept', 'decline'])(
    'closes a shared estimate (%s)',
    async (answer) => {
      const { token } = await post(
        `/ob/estimates/${await createEstimate()}/acceptance-link`,
      );
      await expectClosedWhileSuspended(
        (t) => [
          { method: 'get', path: `/ob/public/estimates/${t}` },
          {
            method: 'post',
            path: `/ob/public/estimates/${t}/${answer}`,
            body: NAME,
          },
        ],
        token,
      );
    },
  );

  it.each(['approve', 'decline'])(
    'closes the payment status and the test checkout (%s)',
    async (answer) => {
      const { token } = await post(
        `/ob/invoices/${await createInvoice()}/share-link`,
      );
      const pay = await api()
        .post(`/ob/public/invoices/${token}/pay`)
        .send({ amount: '10.00', method: 'card' });
      expect(pay.status).toBe(200);

      await expectClosedWhileSuspended(
        (t) => [{ method: 'get', path: `/ob/public/payments/${t}` }],
        pay.body.public_ref,
      );
      await expectClosedWhileSuspended(
        (t) => [
          { method: 'get', path: `/ob/payments/test-checkout/${t}` },
          { method: 'post', path: `/ob/payments/test-checkout/${t}/${answer}` },
        ],
        pay.body.redirect_url.split('/pay/test/')[1],
      );
    },
  );

  const paymentLinkCalls = (t: string): Call[] => [
    { method: 'get', path: `/payment-links/${t}/invoice` },
    { method: 'get', path: `/payment-links/${t}/invoice/pdf` },
    { method: 'post', path: `/payment-links/${t}/stripe_checkout_session` },
  ];

  it('closes the three payment link routes', async () => {
    const token = await paymentLink('public');
    await suspended(async () => {
      const unknown = paymentLinkCalls(UNKNOWN);
      for (const [i, call] of paymentLinkCalls(token).entries()) {
        const res = await send(call);
        const same = await send(unknown[i]);
        expect([call.path, res.status]).toEqual([call.path, 404]);
        expect([same.status, same.body]).toEqual([res.status, res.body]);
        expect(res.text).not.toMatch(/suspend/i);
      }
    });
    for (const call of paymentLinkCalls(token)) {
      const res = await send(call);
      expect([call.path, res.status < 300]).toEqual([call.path, true]);
    }
  });

  it('opens a payment link that is not shared to members only', async () => {
    const token = await paymentLink('private');
    const email = `stranger-${Date.now()}@example.com`;
    const password = '1231231230';
    await api()
      .post('/auth/signup')
      .send({ firstName: 'Test', lastName: 'Stranger', email, password })
      .expect(201);
    const stranger = await api().post('/auth/signin').send({ email, password });
    expect(stranger.body.access_token).toBeTruthy();

    const key = `bc_${randomBytes(16).toString('hex')}`;
    await knex('api_keys').insert({
      keyHash: createHash('sha256').update(key).digest('hex'),
      keyPrefix: key.slice(0, 8),
      name: 'Test',
      userId: authenticatedUserId,
      tenantId,
      createdAt: new Date(),
    });

    for (const call of paymentLinkCalls(token)) {
      const open = (authorization?: string) => {
        const req = send(call).set('organization-id', orgainzationId);
        return authorization ? req.set('Authorization', authorization) : req;
      };
      for (const authorization of [
        undefined,
        'Bearer not-a-session',
        `Bearer ${stranger.body.access_token}`,
      ]) {
        const res = await open(authorization);
        expect(res.body.errors?.[0]?.type).toBe('PAYMENT_LINK_NOT_SHARED');
      }
      expect((await open(AuthorizationHeader)).status).toBeLessThan(300);
      expect((await open(`Bearer ${key}`)).status).toBeLessThan(300);
    }
  });
});
