import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

// Evenbooks M8 G38: journal entries, expenses and sales receipts imported from CSV through
// /ob/migration/qbo/:resource (design/m8-g38-import.md). Names are unique per run.

const api = () => request(app.getHttpServer());
const authed = (r: request.Test) =>
  r
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);

const tag = faker.string.alphanumeric({ length: 6 }).toUpperCase();
const names = {
  bank: `G38 Bank ${tag}`,
  supplies: `G38 Supplies ${tag}`,
  sales: `G38 Sales ${tag}`,
  customer: `G38 Customer ${tag}`,
  item: `G38 Service ${tag}`,
};

const createAccount = async (name: string, accountType: string) => {
  const res = await authed(api().post('/accounts')).send({ name, accountType });
  expect([200, 201]).toContain(res.status);
  return res.body.id ?? res.body.data?.id;
};

const dryRun = (resource: string, content: string) =>
  authed(api().post(`/ob/migration/qbo/${resource}/dry-run`)).send({ content });
const commit = (resource: string, content: string) =>
  authed(api().post(`/ob/migration/qbo/${resource}/commit`)).send({ content });

describe('Evenbooks G38 transaction import (e2e)', () => {
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    ids.bank = await createAccount(names.bank, 'bank');
    ids.supplies = await createAccount(names.supplies, 'expense');
    const salesId = await createAccount(names.sales, 'income');
    await authed(api().post('/customers')).send({
      customerType: 'business',
      displayName: names.customer,
      currencyCode: 'USD',
    });
    await authed(api().post('/items')).send({
      name: names.item,
      type: 'service',
      sellable: true,
      purchasable: false,
      sellPrice: 40,
      sellAccountId: salesId,
    });
  });

  const journal = [
    'Journal no,Date,Account,Debits,Credits',
    `JE-${tag},2025-01-15,${names.supplies},120.50,`,
    `JE-${tag},2025-01-15,${names.bank},,120.50`,
  ].join('\n');

  it('dry run reports an unbalanced journal and commit refuses it', async () => {
    const bad = journal.replace(',,120.50', ',,120.49');
    const dr = await dryRun('journal-entries', bad);
    expect(dr.status).toBe(200);
    expect(dr.body.rows[0].errors.map((e) => e.code)).toEqual([
      'JOURNAL_UNBALANCED',
    ]);
    const cm = await commit('journal-entries', bad);
    expect(cm.status).toBe(400);
    // Nothing was written: the good file still plans a create, with no number clash and no link.
    const after = await dryRun('journal-entries', journal);
    expect(after.body.rows[0]).toMatchObject({
      action: 'create',
      entity_id: null,
      errors: [],
    });
  });

  it('refuses a number used by a journal that was not imported', async () => {
    const number = `MJ-${tag}`;
    const made = await authed(api().post('/manual-journals')).send({
      date: '2025-01-10',
      journalNumber: number,
      publish: true,
      entries: [
        { index: 1, accountId: ids.supplies, debit: 1 },
        { index: 2, accountId: ids.bank, credit: 1 },
      ],
    });
    expect([200, 201]).toContain(made.status);
    const file = [
      'Journal no,Date,Account,Debits,Credits',
      `${number},2025-01-10,${names.supplies},1.00,`,
      `${number},2025-01-10,${names.bank},,1.00`,
    ].join('\n');
    const dr = await dryRun('journal-entries', file);
    expect(dr.body.rows[0].errors.map((e) => e.code)).toEqual([
      'DOCUMENT_NUMBER_EXISTS',
    ]);
  });

  it('imports a journal once and edits it on a re-run', async () => {
    const first = await commit('journal-entries', journal);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ created: 1, failed: 0 });
    const again = await commit('journal-entries', journal);
    expect(again.body).toMatchObject({ created: 0, updated: 1, failed: 0 });
    expect(again.body.rows[0].id).toBe(first.body.rows[0].id);
    const res = await authed(
      api().get(`/manual-journals/${first.body.rows[0].id}`),
    );
    expect(res.status).toBe(200);
  });

  it('imports a split expense and a sales receipt', async () => {
    const exp = await commit(
      'expenses',
      [
        'Ref no,Date,Payment account,Expense account,Amount',
        `EXP-${tag},2025-01-20,${names.bank},${names.supplies},50.00`,
        `EXP-${tag},2025-01-20,${names.bank},${names.supplies},25.25`,
      ].join('\n'),
    );
    expect(exp.body).toMatchObject({ created: 1, failed: 0 });
    const sr = await commit(
      'sales-receipts',
      [
        'Num,Customer,Date,Deposit to,Product/Service,Qty,Rate',
        `SR-${tag},${names.customer},2025-02-02,${names.bank},${names.item},2,40.00`,
      ].join('\n'),
    );
    expect(sr.body).toMatchObject({ created: 1, failed: 0 });
  });

  it('needs a known resource', async () => {
    const res = await dryRun('payments', 'x');
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
