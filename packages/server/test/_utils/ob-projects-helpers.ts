import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from '../init-app-test';

/** Evenbooks M7.2 e2e helpers (projects, time, billing). */
export const api = () => ({
  get: (url: string) =>
    request(app.getHttpServer())
      .get(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader),
  post: (url: string, body: object) =>
    request(app.getHttpServer())
      .post(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send(body),
  put: (url: string, body: object) =>
    request(app.getHttpServer())
      .put(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send(body),
  patch: (url: string, body: object) =>
    request(app.getHttpServer())
      .patch(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send(body),
  delete: (url: string) =>
    request(app.getHttpServer())
      .delete(url)
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader),
});

export const today = new Date().toISOString().slice(0, 10);
export const uniq = () =>
  `${Date.now()}-${faker.string.alphanumeric({ length: 5 })}`;

export const errorType = (res: request.Response) => res.body?.errors?.[0]?.type;

export async function cancelLock() {
  await api().put('/transactions-locking/cancel-lock', {
    reason: 'Cancel lock for e2e test',
  });
}

export async function createCustomer(label = 'M7 Customer') {
  const res = await api().post('/customers', {
    displayName: `${label} ${uniq()}`,
    customerType: 'business',
    currencyCode: 'USD',
  });
  return res.body.id as number;
}

export async function createVendor(label = 'M7 Vendor') {
  const res = await api().post('/vendors', {
    displayName: `${label} ${uniq()}`,
    currencyCode: 'USD',
  });
  return res.body.id as number;
}

export async function createServiceItem(sellPrice: number | null = 80) {
  const res = await api().post('/items', {
    name: `M7 Service ${uniq()}`,
    type: 'service',
    sellable: true,
    purchasable: true,
    sellAccountId: 1026,
    costAccountId: 1019,
    costPrice: 10,
    ...(sellPrice === null ? {} : { sellPrice }),
  });
  return parseInt(res.body.id, 10);
}

export async function createProject(customerId: number, extra = {}) {
  const res = await api().post('/ob/projects', {
    name: `Kitchen remodel ${uniq()}`,
    customerId,
    startDate: today,
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
}

export async function createEmployee(costRate?: number, from = '2000-01-01') {
  const res = await api().post('/ob/employees', {
    displayName: `M7 Worker ${uniq()}`,
  });
  expect(res.status).toBe(201);
  if (costRate !== undefined) {
    const r = await api().put(`/ob/cost-rates/employee/${res.body.id}`, {
      rates: [{ costRate, effectiveFrom: from }],
    });
    expect(r.status).toBe(200);
  }
  return res.body.id as number;
}

/**
 * One year of the general ledger (the journal report), for before/after ledger checks.
 *
 * Every e2e spec shares one organization, and background jobs an earlier spec queued (recurring
 * transactions, inventory cost) can post while a later spec runs. So an org-wide report for today can move
 * between two reads. A spec that dates its own documents in a year no other spec posts in, and compares only
 * that year, sees only its own changes. Row ids and created-at times are left out and the order is fixed,
 * because an edit may rewrite a document's GL rows with the same content; accounts, contacts, numbers,
 * notes and amounts are all compared.
 */
export async function yearJournal(year: number) {
  const res = await api().get(
    `/reports/journal?fromDate=${year}-01-01&toDate=${year}-12-31`,
  );
  expect(res.status).toBe(200);
  const key = (x: object) => JSON.stringify(x);
  return (res.body.data as any[])
    .map((g) => ({
      ...g,
      entries: (g.entries as any[])
        .map(({ entry_id: _id, created_at: _at, ...line }) => line)
        .sort((x, y) => key(x).localeCompare(key(y))),
    }))
    .sort((x, y) => key(x).localeCompare(key(y)));
}

/** `Type:id` of each document in a yearJournal() snapshot, to prove it holds a spec's own postings. */
export const journalDocs = (journal: any[]) =>
  journal.map((g) => `${g.transaction_type}:${g.reference_id}`);

/**
 * Posts a small published expense dated `date`, so a yearJournal() snapshot of a non-posting action is
 * never an empty report that would pass trivially.
 */
export async function postAnchorExpense(date: string) {
  const res = await api().post('/expenses', {
    exchangeRate: 1,
    paymentAccountId: 1000,
    referenceNo: `anchor-${uniq()}`,
    publish: true,
    paymentDate: date,
    categories: [
      { index: 1, expenseAccountId: 1021, amount: 1.25, description: 'Anchor' },
    ],
  });
  expect(res.status).toBe(201);
  return res.body.id as number;
}

/** Trial balance totals for today (non-posting checks). */
export async function trialBalance() {
  const res = await api().get(
    `/reports/trial-balance-sheet?fromDate=2000-01-01&toDate=${today}`,
  );
  const t = res.body?.data?.total ?? res.body?.total;
  return { debit: Number(t.debit), credit: Number(t.credit) };
}

const walk = (rows: any[] = []): any[] =>
  rows.flatMap((r) => [r, ...walk(r.children)]);

/** Ledger lines of one transaction in the C3 transactions report, optionally project-filtered. */
export async function ledgerLines(
  referenceType: string,
  referenceId: number,
  projectIds?: string,
) {
  const res = await api().get(
    `/ob/reports/transactions?from_date=2000-01-01&to_date=${today}&account_scope=all&group_by=none&layout=lines&transaction_types=${referenceType}` +
      (projectIds !== undefined ? `&project_ids=${projectIds}` : ''),
  );
  expect(res.status).toBe(200);
  return walk(res.body.rows).filter(
    (r) =>
      r.link?.reference_type === referenceType &&
      Number(r.link?.reference_id) === Number(referenceId),
  );
}

const findRow = (rows: any[] = [], id: string): any => {
  for (const r of rows) {
    if (r.id === id) return r;
    const hit = findRow(r.children, id);
    if (hit) return hit;
  }
  return null;
};

/** A P&L sheet node total (e.g. NET_INCOME). */
export const rowTotal = (rows: any[], id: string): number =>
  Number(findRow(rows, id)?.total?.amount ?? 0);
