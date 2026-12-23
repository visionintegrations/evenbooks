import request = require('supertest');
import { faker } from '@faker-js/faker';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Knex } from 'knex';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { collectRoutes } from '../src/modules/ob/Permissions/RouteInventory';
import {
  CHECKED_IN_HANDLER,
  REVIEWED_FOR_READ_ONLY,
} from '../src/modules/ob/Permissions/RoutePermissions.allowList';

/**
 * Evenbooks: what members with the built-in Accountant and Read-only roles can
 * do, over HTTP. The role definitions are in
 * src/modules/ob/Permissions/PredefinedRoles.ts.
 */
const PASSWORD = 'Member-roles-pass-1';
const DAY = '2026-02-10';
const MISSING_ID = '999999999';

type RoleSlug = 'admin' | 'staff' | 'accountant' | 'read-only';
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Call = (method: Method, url: string, body?: object) => request.Test;
interface Member {
  id: number;
  email: string;
  call: Call;
  inCompany: (organizationId: string) => Call;
}

const http = () => request(app.getHttpServer());
const knex = () => app.get<Knex>(SystemKnexConnection);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const tag = faker.string.alphanumeric(8);

const caller =
  (authorization: string, organizationId: string): Call =>
  (method, url, body) => {
    const req = http()
      [method](url)
      .set('Authorization', authorization)
      .set('organization-id', organizationId);
    return body ? req.send(body) : req;
  };
const ownerIn = (organizationId: string) =>
  caller(AuthorizationHeader, organizationId);
const idOf = (res: request.Response) =>
  Number(res.body.id ?? res.body.data?.id);

let owner: Call;
let roleIds: Record<RoleSlug, number>;
let accountant: Member;
let readOnly: Member;

const rolesOf = async (call: Call): Promise<Record<RoleSlug, number>> => {
  const res = await call('get', '/roles').expect(200);
  const bySlug = Object.fromEntries(
    res.body.map((role: any) => [role.slug, Number(role.id)]),
  );
  expect(bySlug).toMatchObject({
    admin: expect.any(Number),
    staff: expect.any(Number),
    accountant: expect.any(Number),
    'read-only': expect.any(Number),
  });
  return bySlug as Record<RoleSlug, number>;
};

const inviteToken = async (call: Call, email: string, roleId: number) => {
  const res = await call('patch', '/invite', { email, roleId }).expect(200);
  const invite = await knex()('user_invites')
    .where({ email })
    .orderBy('id', 'desc')
    .first();
  return { id: Number(res.body.invited_user.id), token: String(invite.token) };
};

/** Invites a new person into the shared company and signs them in. */
const member = async (role: RoleSlug): Promise<Member> => {
  const email = `roles-${faker.string.alphanumeric(12).toLowerCase()}@example.com`;
  const { id, token } = await inviteToken(owner, email, roleIds[role]);
  await http()
    .post(`/invite/accept/${token}`)
    .send({ firstName: 'Role', lastName: 'Member', password: PASSWORD })
    .expect(201);
  const signin = await http()
    .post('/auth/signin')
    .send({ email, password: PASSWORD })
    .expect(201);
  const inCompany = (organizationId: string) =>
    caller(`Bearer ${signin.body.access_token}`, organizationId);
  return { id, email, call: inCompany(orgainzationId), inCompany };
};

/** Records of the shared company, made by its owner. */
const books = {
  customerId: 0,
  vendorId: 0,
  itemId: 0,
  bankId: 0,
  incomeId: 0,
};
const invoiceBody = () => ({
  customerId: books.customerId,
  invoiceDate: DAY,
  dueDate: '2026-03-10',
  invoiceNo: faker.string.uuid(),
  delivered: true,
  entries: [{ index: 1, itemId: books.itemId, quantity: 2, rate: 50 }],
});
const billBody = () => ({
  vendorId: books.vendorId,
  billDate: DAY,
  dueDate: '2026-03-10',
  billNumber: faker.string.alphanumeric(12),
  open: true,
  entries: [{ index: 1, itemId: books.itemId, quantity: 1, rate: 30 }],
});
const journalBody = () => ({
  date: DAY,
  journalNumber: faker.string.uuid(),
  publish: true,
  entries: [
    { index: 1, debit: 100, credit: 0, accountId: books.bankId },
    { index: 2, debit: 0, credit: 100, accountId: books.incomeId },
  ],
});
const setting = (group: string, key: string, value: unknown) => ({
  options: [{ group, key, value }],
});

const created = async (url: string, body: object) => {
  const res = await owner('post', url, body);
  expect({ url, status: res.status, body: res.body }).toMatchObject({
    status: expect.any(Number),
  });
  expect([200, 201]).toContain(res.status);
  return idOf(res);
};

beforeAll(async () => {
  owner = ownerIn(orgainzationId);
  roleIds = await rolesOf(owner);
  accountant = await member('accountant');
  readOnly = await member('read-only');

  const account = (name: string, accountType: string) =>
    created('/accounts', { name: `${name} ${tag}`, accountType });
  books.bankId = await account('Roles bank', 'bank');
  books.incomeId = await account('Roles income', 'income');
  const expenseId = await account('Roles expense', 'expense');
  books.customerId = await created('/customers', {
    customerType: 'business',
    displayName: `Roles customer ${tag}`,
    currencyCode: 'USD',
  });
  books.vendorId = await created('/vendors', {
    displayName: `Roles vendor ${tag}`,
    currencyCode: 'USD',
  });
  books.itemId = await created('/items', {
    name: `Roles item ${tag}`,
    type: 'service',
    sellable: true,
    purchasable: true,
    sellPrice: 50,
    costPrice: 30,
    sellAccountId: books.incomeId,
    costAccountId: expenseId,
  });
}, 300_000);

/** The areas both roles can open. */
const READS = [
  '/accounts',
  '/items',
  '/customers',
  '/vendors',
  '/sale-invoices',
  '/sale-estimates',
  '/sale-receipts',
  '/credit-notes',
  '/payments-received',
  '/bills',
  '/vendor-credits',
  '/bill-payments',
  '/expenses',
  '/manual-journals',
  '/tax-rates',
  '/closing-date',
  '/users',
  '/roles',
  `/reports/balance-sheet?fromDate=2026-01-01&toDate=2026-12-31`,
  `/reports/profit-loss-sheet?fromDate=2026-01-01&toDate=2026-12-31`,
  `/reports/trial-balance-sheet?fromDate=2026-01-01&toDate=2026-12-31`,
  `/reports/general-ledger?fromDate=2026-01-01&toDate=2026-12-31`,
];
const readStatuses = async (call: Call) => {
  const failed: string[] = [];
  for (const url of READS) {
    const res = await call('get', url);
    if (res.status !== 200) failed.push(`${res.status} ${url}`);
  }
  return failed;
};

/** Administration that neither role may do. */
const adminOnly = (): [Method, string, object?][] => [
  ['put', '/organization', { name: 'Renamed by e2e' }],
  ['patch', '/invite', { email: 'x@example.com', roleId: roleIds.staff }],
  ['post', '/invite/bulk', { users: [] }],
  ['put', `/users/${readOnly.id}/inactivate`],
  ['delete', `/users/${readOnly.id}`],
  ['post', '/roles', { roleName: 'e2e', permissions: [] }],
  ['put', `/roles/${roleIds.staff}`, { roleName: 'e2e', permissions: [] }],
  ['delete', `/roles/${roleIds.staff}`],
  ['get', '/api-keys'],
  ['post', '/api-keys/generate', { name: 'e2e' }],
  ['put', '/api-keys/1/revoke'],
  ['get', '/webhooks'],
  ['post', '/webhooks', { url: 'https://example.com/hook', events: [] }],
  ['put', '/webhooks/1', {}],
  ['delete', '/webhooks/1'],
];
const notForbidden = async (
  call: Call,
  calls: [Method, string, object?][],
): Promise<string[]> => {
  const reached: string[] = [];
  for (const [method, url, body] of calls) {
    const res = await call(method, url, body);
    if (res.status !== 403) reached.push(`${res.status} ${method} ${url}`);
  }
  return reached;
};
const expectOwnRoleFixed = async (person: Member, own: RoleSlug) => {
  const edit = (id: number, email: string, roleId: number) =>
    person.call('put', `/users/${id}`, {
      firstName: 'Role',
      lastName: 'Member',
      email,
      roleId,
    });
  for (const role of ['admin', 'staff'] as const) {
    const res = await edit(person.id, person.email, roleIds[role]);
    expect(res.status).toBe(400);
    expect(res.body.errors[0].type).toBe('CANNOT_AUTHORIZED_USER_MUTATE_ROLE');
  }
  const other = person === accountant ? readOnly : accountant;
  await edit(other.id, other.email, roleIds.admin).expect(403);

  const users = await owner('get', '/users').expect(200);
  const row = users.body.find((user: any) => Number(user.id) === person.id);
  expect(Number(row.role_id)).toBe(roleIds[own]);
};

describe('Accountant (e2e)', () => {
  it('opens the books and the reports', async () => {
    expect(await readStatuses(accountant.call)).toEqual([]);
  });

  it('creates an invoice, a bill and a journal entry', async () => {
    for (const [url, body] of [
      ['/sale-invoices', invoiceBody()],
      ['/bills', billBody()],
      ['/manual-journals', journalBody()],
    ] as const) {
      const res = await accountant.call('post', url, body);
      expect({ url, status: res.status }).toEqual({ url, status: 201 });
      await accountant.call('get', `${url}/${idOf(res)}`).expect(200);
    }
  });

  it('sets and clears the closing date', async () => {
    const before = (await owner('get', '/closing-date').expect(200)).body.data;
    try {
      await accountant
        .call('put', '/closing-date', {
          closingDate: '2001-01-31',
          mode: 'warn',
        })
        .expect(200);
      const after = await accountant.call('get', '/closing-date').expect(200);
      expect(after.body.data.closing_date).toContain('2001-01-31');
      await accountant.call('delete', '/closing-date').expect(200);
    } finally {
      if (before?.closing_date) {
        await owner('put', '/closing-date', {
          closingDate: before.closing_date,
          mode: 'warn',
        });
      }
    }
  });

  it('is refused company details, users, roles, invites, API keys and webhooks', async () => {
    expect(await notForbidden(accountant.call, adminOnly())).toEqual([]);
  });

  it('cannot change a role, their own or somebody else’s', async () => {
    await expectOwnRoleFixed(accountant, 'accountant');
  });
});

describe('Read-only (e2e)', () => {
  it('opens the same areas', async () => {
    expect(await readStatuses(readOnly.call)).toEqual([]);
  });

  it('is refused the administration', async () => {
    expect(await notForbidden(readOnly.call, adminOnly())).toEqual([]);
    await expectOwnRoleFixed(readOnly, 'read-only');
  });

  it('is refused every changing route', async () => {
    const reviewed = new Set(Object.values(REVIEWED_FOR_READ_ONLY).flat());
    const calls = collectRoutes()
      .filter((route) => !route.key.startsWith('GET ') && !route.isPublic)
      .filter((route) => !reviewed.has(route.key))
      .map((route): [Method, string, object] => {
        const [method, path] = route.key.split(' ');
        const url = path.replace(/:[A-Za-z_]+/g, MISSING_ID);
        return [method.toLowerCase() as Method, url, {}];
      });
    expect(calls.length).toBeGreaterThan(200);
    expect(await notForbidden(readOnly.call, calls)).toEqual([]);
  }, 300_000);
});

describe('Routes that check the permission in the handler (e2e)', () => {
  const staticDirname = (global as any).__static_dirname;
  let uploads: string;
  let calls: Record<string, (call: Call) => request.Test>;

  beforeAll(async () => {
    uploads = mkdtempSync(join(tmpdir(), 'evenbooks-roles-'));
    mkdirSync(join(uploads, 'imports'));
    (global as any).__static_dirname = uploads;

    const upload = (call: Call) =>
      call('post', '/import/file')
        .field('resource', 'Expense')
        .attach(
          'file',
          Buffer.from(
            'Date,Payment Account,Expense Account,Amount,Publish\n2026-01-01,Petty Cash,Rent,1,T',
          ),
          { filename: 'expenses.csv', contentType: 'text/csv' },
        );
    const uploaded = await upload(owner).expect(200);
    const importId = uploaded.body.import.import_id;

    const template = () => ({
      name: `Roles template ${faker.string.alphanumeric(10)}`,
      txnType: 'bill',
      scheduleType: 'unscheduled',
      payload: billBody(),
    });
    const recurring = '/ob/recurring-transactions';
    const templateId = await created(recurring, template());
    // Only a template with a schedule has a next occurrence to run.
    const scheduledId = await created(recurring, {
      ...template(),
      scheduleType: 'scheduled',
      frequency: 'month',
      repeatInterval: 1,
      startDate: '2040-01-15',
    });

    const externalId = {
      source: 'e2e-roles',
      externalId: tag,
      entityType: 'customer',
      entityId: books.customerId,
    };
    await owner('put', '/integrations/external-ids', externalId).expect(200);
    const listed = await owner(
      'get',
      `/integrations/external-ids?entityType=customer&entityId=${books.customerId}`,
    ).expect(200);
    const externalRow = (listed.body.data ?? listed.body)[0];

    const receiptId = await created('/sale-receipts', {
      customerId: books.customerId,
      depositAccountId: books.bankId,
      receiptDate: DAY,
      receiptNumber: faker.string.uuid(),
      closed: true,
      entries: [{ index: 1, itemId: books.itemId, quantity: 1, rate: 50 }],
    });

    const run = {
      report: 'trial-balance',
      as_of: '2030-12-31',
      content:
        'Sample Co.\nTrial Balance\nAs of December 31, 2030\n\n,Debit,Credit\nCash,1.00,\nSales,,1.00\nTOTAL,1.00,1.00',
    };
    const runId = await created('/ob/tie-out/runs', run);

    const customers = { content: `Name\nRoles import ${tag}` };
    calls = {
      'PUT /settings': (call) =>
        call('put', '/settings', setting('sales_invoices', 'table_size', 's')),
      'PATCH /contacts/:id/inactivate': (call) =>
        call('patch', `/contacts/${books.customerId}/inactivate`),
      'PATCH /contacts/:id/activate': (call) =>
        call('patch', `/contacts/${books.customerId}/activate`),
      'POST /import/file': upload,
      'POST /import/:import_id/mapping': (call) =>
        call('post', `/import/${importId}/mapping`, {
          mapping: [
            { from: 'Date', to: 'paymentDate', dateFormat: 'YYYY-MM-DD' },
            { from: 'Payment Account', to: 'paymentAccountId' },
            {
              group: 'categories',
              from: 'Expense Account',
              to: 'expenseAccountId',
            },
            { group: 'categories', from: 'Amount', to: 'amount' },
            { from: 'Publish', to: 'publish' },
          ],
        }),
      'POST /import/:import_id/import': (call) =>
        call('post', `/import/${importId}/import`),
      'PUT /ob/custom-field-values/:entityType/:entityId': (call) =>
        call('put', `/ob/custom-field-values/Customer/${books.customerId}`, {
          values: [],
        }),
      'PUT /integrations/external-ids': (call) =>
        call('put', '/integrations/external-ids', externalId),
      'POST /ob/migration/qbo/:resource/dry-run': (call) =>
        call('post', '/ob/migration/qbo/customers/dry-run', customers),
      'POST /ob/migration/qbo/:resource/commit': (call) =>
        call('post', '/ob/migration/qbo/customers/commit', customers),
      'POST /ob/recurring-transactions': (call) =>
        call('post', recurring, template()),
      'PUT /ob/recurring-transactions/:id': (call) =>
        call('put', `${recurring}/${templateId}`, template()),
      'POST /ob/recurring-transactions/:id/pause': (call) =>
        call('post', `${recurring}/${templateId}/pause`),
      'POST /ob/recurring-transactions/:id/resume': (call) =>
        call('post', `${recurring}/${templateId}/resume`),
      'POST /ob/recurring-transactions/:id/use': (call) =>
        call('post', `${recurring}/${templateId}/use`, { date: DAY }),
      'POST /ob/recurring-transactions/:id/run': (call) =>
        call('post', `${recurring}/${scheduledId}/run`),
      'PUT /ob/payment-details/:type/:id': (call) =>
        call('put', `/ob/payment-details/sale_receipt/${receiptId}`, {}),
      'POST /ob/tie-out/runs': (call) => call('post', '/ob/tie-out/runs', run),
      'PUT /ob/tie-out/runs/:id/mappings': (call) =>
        call('put', `/ob/tie-out/runs/${runId}/mappings`, { mappings: [] }),
      // The deletes come last: the Accountant's calls go through.
      'DELETE /integrations/external-ids/:id': (call) =>
        call('delete', `/integrations/external-ids/${externalRow.id}`),
      'DELETE /ob/recurring-transactions/:id': (call) =>
        call('delete', `${recurring}/${templateId}`),
      'DELETE /ob/tie-out/runs/:id': (call) =>
        call('delete', `/ob/tie-out/runs/${runId}`),
    };
  }, 120_000);

  afterAll(() => {
    (global as any).__static_dirname = staticDirname;
    rmSync(uploads, { recursive: true, force: true });
  });

  const statuses = async (call: Call) => {
    const result: Record<string, number> = {};
    for (const [route, send] of Object.entries(calls)) {
      const res = await send(call);
      result[route] = res.status;
    }
    return result;
  };

  it('covers the reviewed list', () => {
    expect(Object.keys(calls).sort()).toEqual(
      [...REVIEWED_FOR_READ_ONLY[CHECKED_IN_HANDLER]].sort(),
    );
  });

  it('refuses a Read-only member', async () => {
    const result = await statuses(readOnly.call);
    expect(Object.entries(result).filter(([, s]) => s !== 403)).toEqual([]);
  });

  it('lets an Accountant through with the same requests', async () => {
    const result = await statuses(accountant.call);
    expect(Object.entries(result).filter(([, s]) => s >= 300)).toEqual([]);
  });
});

describe('General settings (e2e)', () => {
  const value = async (group: string, key: string, call = owner) => {
    const res = await call('get', '/settings').expect(200);
    return res.body.find((row: any) => row.group === group && row.key === key)
      ?.value;
  };

  it('refuses the transaction locks to everybody, the owner included', async () => {
    const before = await owner('get', '/transactions-locking').expect(200);
    for (const call of [owner, accountant.call, readOnly.call]) {
      for (const group of [
        'transactions-locking',
        'transactions-locking.all',
        '["transactions-locking"]',
      ]) {
        await call('put', '/settings', setting(group, 'active', true)).expect(
          403,
        );
      }
    }
    const after = await owner('get', '/transactions-locking').expect(200);
    expect(after.body).toEqual(before.body);
  });

  it('lets an Accountant change the numbering, not the company name', async () => {
    const [group, key] = ['sales_invoices', 'number_prefix'];
    const before = await value(group, key);
    const prefix = `R${tag}-`;
    try {
      await accountant
        .call('put', '/settings', setting(group, key, prefix))
        .expect(200);
      expect(await value(group, key)).toBe(prefix);
    } finally {
      await owner('put', '/settings', setting(group, key, before ?? ''));
    }

    const name = setting('organization', 'name', 'Renamed by e2e');
    await accountant.call('put', '/settings', name).expect(403);
    // One refused option refuses the whole request.
    const mixed = [...setting(group, key, 'X-').options, ...name.options];
    await accountant.call('put', '/settings', { options: mixed }).expect(403);
    expect(await value(group, key)).not.toBe('X-');
    await readOnly
      .call('put', '/settings', setting(group, key, 'X-'))
      .expect(403);
  });

  it('shows neither role a secret', async () => {
    const [group, key] = ['sms-integration', 'twilio_auth_token'];
    const secret = `secret-${tag}`;
    const before = await value(group, key);
    await owner('put', '/settings', setting(group, key, secret)).expect(200);
    try {
      expect(await value(group, key)).toBe(secret);
      for (const { call } of [accountant, readOnly]) {
        const res = await call('get', '/settings').expect(200);
        expect(JSON.stringify(res.body)).not.toContain(secret);
        expect(await value(group, `${key}_configured`, call)).toBe(true);
      }
    } finally {
      await owner('put', '/settings', setting(group, key, before ?? ''));
    }
  });
});

describe('Admin and Staff keep what they had (e2e)', () => {
  it('lets an Admin manage roles, keys and webhooks and save settings', async () => {
    const { call } = await member('admin');
    expect(await readStatuses(call)).toEqual([]);
    await call('get', '/api-keys').expect(200);
    await call('get', '/webhooks').expect(200);
    await call('put', '/settings', setting('bills', 'table_size', 's')).expect(
      200,
    );
    const role = await call('post', '/roles', {
      roleName: `Roles e2e ${tag}`,
      roleDescription: 'e2e',
      permissions: [{ subject: 'Item', ability: 'View', value: true }],
    }).expect(201);
    await call('delete', `/roles/${idOf(role)}`).expect(200);
  });

  it('lets Staff enter documents, not administer or close the books', async () => {
    const { call } = await member('staff');
    await call('post', '/sale-invoices', invoiceBody()).expect(201);
    await call('post', '/bills', billBody()).expect(201);
    expect(
      await notForbidden(call, [
        ...adminOnly(),
        ['put', '/closing-date', { closingDate: '2001-01-31', mode: 'warn' }],
        ['put', '/settings', setting('sales_invoices', 'number_prefix', 'X-')],
      ]),
    ).toEqual([]);
  });
});

describe('The roles in a second company (e2e)', () => {
  let secondId: string;

  /** Adds a company for the shared e2e user and waits until it is built. */
  beforeAll(async () => {
    const limit = process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
    process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '0';
    let res: request.Response;
    try {
      res = await http()
        .post('/workspaces')
        .set('Authorization', AuthorizationHeader)
        .send({
          name: 'Second Roles Company',
          baseCurrency: 'USD',
          location: 'US',
          language: 'en',
          fiscalYear: 'january',
          timezone: 'America/New_York',
        });
    } finally {
      if (limit === undefined)
        delete process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
      else process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = limit;
    }
    expect(res.status).toBe(200);
    secondId = String(res.body.organization_id);
    for (let i = 0; i < 300; i++) {
      const job = await http()
        .get(`/workspaces/build/${res.body.job_id}`)
        .set('Authorization', AuthorizationHeader)
        .expect(200);
      if (job.body.is_failed) throw new Error('The company build failed.');
      if (job.body.is_completed) return;
      await sleep(1000);
    }
    throw new Error('The second company was not built in time.');
  }, 600_000);

  it('applies the role of the company the request is for', async () => {
    const inSecond = ownerIn(secondId);
    // A company built now has both roles from the seed.
    const secondRoles = await rolesOf(inSecond);
    const people = [
      { first: 'accountant', second: 'read-only' },
      { first: 'read-only', second: 'accountant' },
    ] as const;
    const status = async (call: Call) => {
      await call('get', '/accounts').expect(200);
      const res = await call('post', '/accounts', {
        name: `Roles ${faker.string.alphanumeric(10)}`,
        accountType: 'expense',
      });
      return res.status < 300 ? 'accountant' : res.status;
    };
    const expected = { accountant: 'accountant', 'read-only': 403 };

    for (const roles of people) {
      const person = await member(roles.first);
      const { token } = await inviteToken(
        inSecond,
        person.email,
        secondRoles[roles.second],
      );
      await person.inCompany(secondId)('get', '/accounts').expect(401);
      await person.call('post', `/invite/join/${token}`).expect(200);

      expect(await status(person.inCompany(secondId))).toBe(
        expected[roles.second],
      );
      expect(await status(person.call)).toBe(expected[roles.first]);
      await person
        .inCompany(secondId)('patch', '/invite', {
          email: 'x@example.com',
          roleId: secondRoles.admin,
        })
        .expect(403);
    }
  });
});
