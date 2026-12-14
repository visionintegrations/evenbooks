import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';

// Evenbooks: banking, import/export, closing-date locking and company
// settings routes follow the member's role. A role that may only work with
// sales invoices cannot reach them; the administrator still can.

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

type Authed = (r: request.Test) => request.Test;

/** Signs in a new member of this organization whose role has only `permissions`. */
const signInRestrictedUser = async (
  permissions: { subject: string; ability: string; value: boolean }[],
): Promise<Authed> => {
  const role = await authed(api().post('/roles')).send({
    roleName: `Permissions limited ${faker.string.alphanumeric(8)}`,
    roleDescription: 'Route permissions e2e: invoices only',
    permissions,
  });
  expect(role.status).toBe(201);
  const roleId = role.body.data?.id ?? role.body.id;
  const email = faker.internet.email().toLowerCase();
  const password = 'StrongPassword123!';
  await authed(api().patch('/invite')).send({ email, roleId }).expect(200);
  const invite = await app
    .get<Knex>(SystemKnexConnection)('user_invites')
    .where({ email })
    .first();
  await api()
    .post(`/invite/accept/${invite.token}`)
    .send({ firstName: 'Limited', lastName: 'User', password })
    .expect(201);
  const signin = await api().post('/auth/signin').send({ email, password });
  expect([200, 201]).toContain(signin.status);
  return (r: request.Test) =>
    r
      .set('Authorization', `Bearer ${signin.body.access_token}`)
      .set('organization-id', orgainzationId);
};

describe('Route permissions for a least-privilege role (e2e)', () => {
  let invoicesOnly: Authed;

  beforeAll(async () => {
    invoicesOnly = await signInRestrictedUser([
      { subject: 'SaleInvoice', ability: 'View', value: true },
      { subject: 'SaleInvoice', ability: 'Create', value: true },
    ]);
  });

  describe('closing-date locking', () => {
    it('an invoices-only role cannot lock transactions', async () => {
      await invoicesOnly(api().put('/transactions-locking/lock'))
        .send({ module: 'all', lock_to_date: '2001-01-01', reason: 'e2e' })
        .expect(403);
    });

    it('an invoices-only role cannot cancel the lock', async () => {
      await invoicesOnly(api().put('/transactions-locking/cancel-lock'))
        .send({ module: 'all', reason: 'e2e' })
        .expect(403);
    });

    it('an invoices-only role cannot unlock a period', async () => {
      await invoicesOnly(api().put('/transactions-locking/unlock-partial'))
        .send({
          module: 'all',
          unlock_from_date: '2001-01-01',
          unlock_to_date: '2001-01-31',
          reason: 'e2e',
        })
        .expect(403);
      await invoicesOnly(
        api().put('/transactions-locking/cancel-unlock-partial'),
      )
        .send({ module: 'all', reason: 'e2e' })
        .expect(403);
    });
  });

  describe('import and export', () => {
    it('an invoices-only role cannot map, preview or run an import it may not create', async () => {
      // An unknown import id has no resource, so only the administrator may proceed.
      const importId = faker.string.uuid();
      await invoicesOnly(api().post(`/import/${importId}/mapping`))
        .send({ mapping: [] })
        .expect(403);
      await invoicesOnly(api().get(`/import/${importId}/preview`)).expect(403);
      await invoicesOnly(api().post(`/import/${importId}/import`)).expect(403);
    });

    it('an invoices-only role cannot download the manual journal sample', async () => {
      await invoicesOnly(api().get('/import/sample'))
        .query({ resource: 'manual_journals', format: 'csv' })
        .expect(403);
    });

    it('an invoices-only role cannot export manual journals but can export invoices', async () => {
      await invoicesOnly(api().get('/export'))
        .query({ resource: 'manual_journals' })
        .set('Accept', 'application/json')
        .expect(403);
      await invoicesOnly(api().get('/export'))
        .query({ resource: 'sale_invoices' })
        .set('Accept', 'application/json')
        .expect(200);
    });

    it('the administrator can still export manual journals', async () => {
      await authed(api().get('/export'))
        .query({ resource: 'manual_journals' })
        .set('Accept', 'application/json')
        .expect(200);
    });
  });

  describe('banking', () => {
    it('an invoices-only role cannot create a bank transaction', async () => {
      await invoicesOnly(api().post('/banking/transactions'))
        .send({
          date: '2030-01-01',
          transaction_type: 'transfer_to_account',
          amount: 10,
          cashflow_account_id: 1000,
          credit_account_id: 1001,
          publish: true,
        })
        .expect(403);
    });

    it('an invoices-only role cannot read bank transactions', async () => {
      await invoicesOnly(api().get('/banking/transactions')).expect(403);
    });

    it('an invoices-only role cannot categorize or uncategorize bank lines', async () => {
      await invoicesOnly(api().post('/banking/categorize'))
        .send({ uncategorized_transaction_ids: [1] })
        .expect(403);
      await invoicesOnly(api().delete('/banking/categorize/1')).expect(403);
      await invoicesOnly(api().delete('/banking/categorize/bulk'))
        .query({ uncategorizedTransactionIds: [1] })
        .expect(403);
    });

    it('an invoices-only role cannot match, unmatch or exclude bank lines', async () => {
      await invoicesOnly(api().post('/banking/matching/match'))
        .send({ uncategorizedTransactions: [1], matchedTransactions: [] })
        .expect(403);
      await invoicesOnly(api().patch('/banking/matching/unmatch/1')).expect(
        403,
      );
      await invoicesOnly(api().put('/banking/exclude/1')).expect(403);
    });

    it('an invoices-only role cannot finish, undo or delete a reconciliation', async () => {
      await invoicesOnly(api().post('/banking/reconciliations/1/finish'))
        .send({})
        .expect(403);
      await invoicesOnly(api().post('/banking/reconciliations/1/undo')).expect(
        403,
      );
      await invoicesOnly(api().delete('/banking/reconciliations/1')).expect(
        403,
      );
    });
  });

  describe('documents and lists', () => {
    it('an invoices-only role cannot create or list sales receipts', async () => {
      await invoicesOnly(api().post('/sale-receipts')).send({}).expect(403);
      await invoicesOnly(api().get('/sale-receipts')).expect(403);
    });

    it('an invoices-only role cannot create bank rules', async () => {
      await invoicesOnly(api().post('/banking/rules'))
        .send({ name: 'e2e rule' })
        .expect(403);
    });

    it('an invoices-only role cannot read the ledger lines of a document', async () => {
      await invoicesOnly(api().get('/reports/transactions-by-reference'))
        .query({ reference_type: 'SaleInvoice', reference_id: 1 })
        .expect(403);
    });

    it('an invoices-only role cannot inactivate a vendor contact', async () => {
      const vendor = await authed(api().post('/vendors')).send({
        displayName: `Permissions vendor ${faker.string.alphanumeric(6)}`,
      });
      expect(vendor.status).toBe(201);
      const vendorId = vendor.body.id ?? vendor.body.data?.id;
      await invoicesOnly(
        api().patch(`/contacts/${vendorId}/inactivate`),
      ).expect(403);
      await authed(api().patch(`/contacts/${vendorId}/inactivate`)).expect(200);
    });
  });

  describe('company settings', () => {
    it('an invoices-only role cannot edit the company profile', async () => {
      await invoicesOnly(api().put('/organization'))
        .send({ name: 'Renamed by e2e' })
        .expect(403);
    });

    it('an invoices-only role cannot change currencies, branches or warehouses', async () => {
      await invoicesOnly(api().post('/currencies'))
        .send({ currencyCode: 'XTS', currencyName: 'Test', currencySign: 'T' })
        .expect(403);
      await invoicesOnly(api().post('/branches/activate')).expect(403);
      await invoicesOnly(api().post('/warehouses/activate')).expect(403);
    });

    it('an invoices-only role cannot change payment methods or item categories', async () => {
      await invoicesOnly(api().post('/payment-services/1'))
        .send({})
        .expect(403);
      await invoicesOnly(api().post('/item-categories'))
        .send({ name: 'e2e category' })
        .expect(403);
    });

    it('an invoices-only role cannot remove a landed cost allocation', async () => {
      await invoicesOnly(api().delete('/landed-cost/1')).expect(403);
    });
  });

  describe('contact auto-complete', () => {
    const tag = `AutoPick${faker.string.alphanumeric(8)}`;
    const listOf = (body: any): any[] =>
      Array.isArray(body) ? body : (body?.data ?? []);

    beforeAll(async () => {
      await authed(api().post('/customers'))
        .send({
          displayName: `${tag} customer`,
          customerType: 'business',
          currencyCode: 'USD',
        })
        .expect(201);
      await authed(api().post('/vendors'))
        .send({ displayName: `${tag} vendor` })
        .expect(201);
    });

    it('a role without customer or vendor view is refused', async () => {
      await invoicesOnly(api().get('/contacts/auto-complete')).expect(403);
    });

    it('a customers-only role sees customers and no vendors', async () => {
      const customersOnly = await signInRestrictedUser([
        { subject: 'Customer', ability: 'View', value: true },
      ]);
      const res = await customersOnly(api().get('/contacts/auto-complete'))
        .query({ keyword: tag })
        .expect(200);
      const rows = listOf(res.body);
      expect(rows.length).toBe(1);
      const service = rows[0].contact_service ?? rows[0].contactService;
      expect(service).toBe('customer');
    });

    it('returns only the picker fields and caps the limit', async () => {
      const res = await authed(api().get('/contacts/auto-complete'))
        .query({ keyword: tag, limit: 5 })
        .expect(200);
      const rows = listOf(res.body);
      expect(rows.length).toBe(2);
      for (const row of rows) {
        for (const key of [
          'balance',
          'opening_balance',
          'openingBalance',
          'email',
          'billing_address_1',
          'billingAddress1',
          'tax_number',
          'taxNumber',
        ]) {
          expect(row).not.toHaveProperty(key);
        }
        expect(row.id).toBeDefined();
      }
      await authed(api().get('/contacts/auto-complete'))
        .query({ limit: 51 })
        .expect(400);
    });
  });

  describe('Stripe Connect', () => {
    it('an invoices-only role cannot open a Stripe onboarding link', async () => {
      await invoicesOnly(api().post('/stripe/account_link'))
        .send({ stripeAccountId: 'acct_e2e_not_ours' })
        .expect(403);
    });

    it('a Stripe account that is not connected to this company is refused', async () => {
      await authed(api().post('/stripe/account_link'))
        .send({ stripeAccountId: `acct_${faker.string.alphanumeric(16)}` })
        .expect(403);
      await authed(api().post('/stripe/account_session'))
        .send({ account: `acct_${faker.string.alphanumeric(16)}` })
        .expect(403);
    });
  });
});
