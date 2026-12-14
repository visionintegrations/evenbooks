import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import {
  api,
  cancelLock,
  createCustomer,
  createEmployee,
  createProject,
  createServiceItem,
  createVendor,
  errorType,
  ledgerLines,
  today,
  uniq,
} from './_utils/ob-projects-helpers';

/**
 * Evenbooks M7.2: projects, project tags on documents (AR2), employees and cost rates.
 * See docs/evenbooks/design/m7-projects-time.md.
 */
let customerId: number;
let otherCustomerId: number;
let itemId: number;

describe('Evenbooks M7.2 projects (e2e)', () => {
  beforeAll(async () => {
    await cancelLock();
    customerId = await createCustomer();
    otherCustomerId = await createCustomer('M7 Other');
    itemId = await createServiceItem();
  });

  it('creates, lists, renames and refuses duplicate names per customer', async () => {
    const name = `Deck build ${uniq()}`;
    const created = await api().post('/ob/projects', {
      name,
      customerId,
      startDate: today,
      endDate: today,
      costEstimate: 1234.5,
    });
    expect(created.status).toBe(201);
    expect(created.body.status).toBe('in_progress');
    expect(created.body.customer_id).toBe(customerId);
    expect(created.body.cost_estimate).toBe(1234.5);

    const dup = await api().post('/ob/projects', { name, customerId });
    expect(errorType(dup)).toBe('PROJECT_NAME_TAKEN');
    // The same name under another customer is fine.
    const other = await api().post('/ob/projects', {
      name,
      customerId: otherCustomerId,
    });
    expect(other.status).toBe(201);

    const noCustomer = await api().post('/ob/projects', { name: 'X' });
    expect(noCustomer.status).toBe(400);
    const badDates = await api().post('/ob/projects', {
      name: `Dates ${uniq()}`,
      customerId,
      startDate: '2026-05-02',
      endDate: '2026-05-01',
    });
    expect(errorType(badDates)).toBe('PROJECT_DATES_INVALID');

    const list = await api().get(`/ob/projects?customer_id=${customerId}`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((p: any) => p.id)).toContain(created.body.id);
  });

  it('moves through statuses and refuses invalid transitions', async () => {
    const id = await createProject(customerId);
    const done = await api().post(`/ob/projects/${id}/status`, {
      status: 'completed',
    });
    expect(done.body.status).toBe('completed');
    expect(done.body.completed_at).toBeTruthy();
    const cancel = await api().post(`/ob/projects/${id}/status`, {
      status: 'canceled',
    });
    expect(cancel.body.status).toBe('canceled');
    const bad = await api().post(`/ob/projects/${id}/status`, {
      status: 'completed',
    });
    expect(errorType(bad)).toBe('PROJECT_STATUS_INVALID');
    const reopen = await api().post(`/ob/projects/${id}/status`, {
      status: 'in_progress',
    });
    expect(reopen.body.status).toBe('in_progress');
  });

  it('tags every invoice GL row with the project and refuses a project of another customer (AR2)', async () => {
    const projectId = await createProject(customerId);
    const mismatch = await api().post('/sale-invoices', {
      customerId: otherCustomerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId,
      entries: [{ index: 1, itemId, quantity: 1, rate: 100 }],
    });
    expect(errorType(mismatch)).toBe('PROJECT_CUSTOMER_MISMATCH');

    // v1: invoices carry the project on the header only.
    const lineProject = await api().post('/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      entries: [{ index: 1, itemId, quantity: 1, rate: 100, projectId }],
    });
    expect(lineProject.status).toBe(400);
    expect(errorType(lineProject)).toBe('PROJECT_INVOICE_LINE_PROJECT');

    const inv = await api().post('/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId,
      entries: [{ index: 1, itemId, quantity: 2, rate: 150 }],
    });
    expect(inv.status).toBe(201);
    const tagged = await ledgerLines(
      'SaleInvoice',
      inv.body.id,
      `${projectId}`,
    );
    const untagged = await ledgerLines('SaleInvoice', inv.body.id, '0');
    expect(tagged.length).toBeGreaterThanOrEqual(2);
    expect(untagged).toHaveLength(0);

    // A project with transactions can't be deleted; an empty one can.
    const del = await api().delete(`/ob/projects/${projectId}`);
    expect(errorType(del)).toBe('PROJECT_HAS_TRANSACTIONS');
    const empty = await createProject(customerId);
    const ok = await api().delete(`/ob/projects/${empty}`);
    expect(ok.status).toBe(200);

    // Void (A1): the reversal carries the project, so project income nets to zero.
    const voided = await api().post(`/sale-invoices/${inv.body.id}/void`, {
      reason: 'e2e',
    });
    expect(voided.status).toBe(200);
    const summary = await api().get(`/ob/projects/${projectId}/summary`);
    expect(summary.body.income).toBe(0);
    const stillUntagged = await ledgerLines('SaleInvoice', inv.body.id, '0');
    expect(stillUntagged).toHaveLength(0);
  });

  it('refuses new tags on a canceled project (invoice, bill, expense, journal)', async () => {
    const projectId = await createProject(customerId);
    await api().post(`/ob/projects/${projectId}/status`, {
      status: 'canceled',
    });
    const inv = await api().post('/sale-invoices', {
      customerId,
      invoiceDate: today,
      dueDate: today,
      delivered: true,
      projectId,
      entries: [{ index: 1, itemId, quantity: 1, rate: 10 }],
    });
    expect(errorType(inv)).toBe('PROJECT_NOT_ACTIVE');
    const vendorId = await createVendor();
    const bill = await api().post('/bills', {
      vendorId,
      billDate: today,
      dueDate: today,
      billNumber: `M7-B-${uniq()}`,
      open: true,
      projectId,
      entries: [{ index: 1, itemId, quantity: 1, rate: 10 }],
    });
    expect(errorType(bill)).toBe('PROJECT_NOT_ACTIVE');
    const journal = await api().post('/manual-journals', {
      date: today,
      journalNumber: `M7-J-${uniq()}`,
      publish: true,
      entries: [
        { index: 1, accountId: 1019, debit: 5, projectId },
        { index: 2, accountId: 1026, credit: 5 },
      ],
    });
    expect(errorType(journal)).toBe('PROJECT_NOT_ACTIVE');
    const missing = await api().post('/manual-journals', {
      date: today,
      journalNumber: `M7-J-${uniq()}`,
      publish: true,
      entries: [
        { index: 1, accountId: 1019, debit: 5, projectId: 99999999 },
        { index: 2, accountId: 1026, credit: 5 },
      ],
    });
    expect(missing.status).toBe(400);
  });

  it('tags bills and journals and sums them as costs in books', async () => {
    const projectId = await createProject(customerId);
    const vendorId = await createVendor();
    const bill = await api().post('/bills', {
      vendorId,
      billDate: today,
      dueDate: today,
      billNumber: `M7-B-${uniq()}`,
      open: true,
      projectId,
      entries: [
        {
          index: 1,
          description: 'Subcontractor',
          costAccountId: 1019,
          quantity: 1,
          rate: 400,
        },
      ],
    });
    expect(bill.status).toBe(201);
    const untagged = await ledgerLines('Bill', bill.body.id, '0');
    expect(untagged).toHaveLength(0);
    const journal = await api().post('/manual-journals', {
      date: today,
      journalNumber: `M7-J-${uniq()}`,
      publish: true,
      entries: [
        { index: 1, accountId: 1019, debit: 50, projectId },
        { index: 2, accountId: 1026, credit: 50 },
      ],
    });
    expect(journal.status).toBe(201);
    const summary = await api().get(`/ob/projects/${projectId}/summary`);
    expect(summary.body.costs_in_books).toBe(450);
    expect(summary.body.profit).toBe(-450);
    const tx = await api().get(`/ob/projects/${projectId}/transactions`);
    expect(tx.status).toBe(200);
  });

  it('manages employees and employee-only cost rates', async () => {
    const id = await createEmployee();
    const put = await api().put(`/ob/cost-rates/employee/${id}`, {
      rates: [
        { costRate: 25, effectiveFrom: '2026-01-01' },
        { costRate: 30, effectiveFrom: '2026-07-01' },
      ],
    });
    expect(put.status).toBe(200);
    expect(put.body.rates).toEqual([
      { cost_rate: 25, effective_from: '2026-01-01' },
      { cost_rate: 30, effective_from: '2026-07-01' },
    ]);
    const dupDate = await api().put(`/ob/cost-rates/employee/${id}`, {
      rates: [
        { costRate: 25, effectiveFrom: '2026-01-01' },
        { costRate: 26, effectiveFrom: '2026-01-01' },
      ],
    });
    expect(errorType(dupDate)).toBe('COST_RATE_DUPLICATE_DATE');
    const vendorId = await createVendor();
    const vendorRate = await api().put(`/ob/cost-rates/vendor/${vendorId}`, {
      rates: [{ costRate: 20, effectiveFrom: '2026-01-01' }],
    });
    expect(errorType(vendorRate)).toBe('COST_RATE_EMPLOYEES_ONLY');

    const off = await api().post(`/ob/employees/${id}/deactivate`, {});
    expect(off.body.active).toBe(false);
    const on = await api().post(`/ob/employees/${id}/reactivate`, {});
    expect(on.body.active).toBe(true);
  });

  it('shows only id, name and active to a TimeActivity View-only role', async () => {
    const id = await createEmployee();
    await api().put(`/ob/employees/${id}`, {
      displayName: `M7 Private ${uniq()}`,
      email: 'private@example.test',
      phone: '555-0100',
      defaultBillRate: 90,
      notes: 'Private',
    });
    // A role that may only view time, signed in as an invited user.
    const role = await api().post('/roles', {
      roleName: `M7 time viewer ${uniq()}`,
      roleDescription: 'View time only',
      permissions: [{ subject: 'TimeActivity', ability: 'View', value: true }],
    });
    expect(role.status).toBe(201);
    const email = faker.internet.email().toLowerCase();
    const password = 'StrongPassword123!';
    const invite = await request(app.getHttpServer())
      .patch('/invite')
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send({ email, roleId: role.body.data.id });
    expect(invite.status).toBe(200);
    const systemKnex = app.get<Knex>(SystemKnexConnection);
    const token = await systemKnex('user_invites').where({ email }).first();
    await request(app.getHttpServer())
      .post(`/invite/accept/${token.token}`)
      .send({ firstName: 'Time', lastName: 'Viewer', password })
      .expect(201);
    await systemKnex('users').where({ email }).update({ verified: true });
    const signin = await request(app.getHttpServer())
      .post('/auth/signin')
      .send({ email, password });
    expect(signin.status).toBe(201);
    const asViewer = (url: string) =>
      request(app.getHttpServer())
        .get(url)
        .set('organization-id', signin.body.organization_id)
        .set('Authorization', `Bearer ${signin.body.access_token}`);

    const list = await asViewer('/ob/employees');
    expect(list.status).toBe(200);
    const mine = list.body.data.find((e: any) => e.id === id);
    expect(Object.keys(mine).sort()).toEqual(['active', 'display_name', 'id']);
    const one = await asViewer(`/ob/employees/${id}`);
    expect(one.status).toBe(200);
    expect(Object.keys(one.body).sort()).toEqual([
      'active',
      'display_name',
      'id',
    ]);
    // The admin still sees the full record; the viewer can't edit.
    const full = await api().get(`/ob/employees/${id}`);
    expect(full.body.email).toBe('private@example.test');
    expect(full.body.default_bill_rate).toBe(90);
    const edit = await request(app.getHttpServer())
      .put(`/ob/employees/${id}`)
      .set('organization-id', signin.body.organization_id)
      .set('Authorization', `Bearer ${signin.body.access_token}`)
      .send({ displayName: 'Nope' });
    expect(edit.status).toBe(403);
  });
});
