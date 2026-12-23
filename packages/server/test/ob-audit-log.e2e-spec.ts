import request = require('supertest');
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { AppModule } from '../src/modules/App/App.module';
import { getAppThrottlers } from '../src/modules/App/AppThrottle.throttlers';
import { AuditLog } from '../src/modules/EE/AuditLogs/models/AuditLog.model';
import { ObAuthEvent } from '../src/modules/ob/Security/models/ObAuthEvent.model';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { TenantModel } from '../src/modules/System/models/TenantModel';

/**
 * Evenbooks: the audit log lists the books' own entries (company database)
 * together with sign-in and security events (system database). One owner has
 * two companies here, and the shared e2e company is a third, unrelated one.
 */
let app: INestApplication;

const PASSWORD = 'Audit-test-password-1';
const CLIENT_IP = '203.0.113.7';
const STAFF_ROLE_ID = 2;
const COMPANY = {
  baseCurrency: 'USD',
  location: 'US',
  language: 'en',
  fiscalYear: 'january',
  timezone: 'America/New_York',
};

const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
const signin = (email: string, password = PASSWORD) =>
  http().post('/auth/signin').send({ email, password });

type As = (req: request.Test) => request.Test;
const as =
  (token: string, organizationId: string): As =>
  (req) =>
    req
      .set('Authorization', `Bearer ${token}`)
      .set('organization-id', organizationId);

const waitForCompany = async (who: As) => {
  for (let i = 0; i < 120; i++) {
    if ((await who(http().get('/users'))).status === 200) return;
    await sleep(1000);
  }
  throw new Error('the company was not built in time');
};
const tenantIdOf = async (organizationId: string) =>
  Number((await TenantModel.query().findOne({ organizationId })).id);

/** Invites a person with the given role, accepts, and signs them in. */
const addMember = async (inviter: As, org: string, roleId = STAFF_ROLE_ID) => {
  const email = uniqueEmail('audit-member');
  await inviter(http().patch('/invite')).send({ email, roleId }).expect(200);
  const invite = await app
    .get<Knex>(SystemKnexConnection)('user_invites')
    .where({ email })
    .first();
  await http()
    .post(`/invite/accept/${invite.token}`)
    .send({ firstName: 'Mia', lastName: 'Member', password: PASSWORD })
    .expect(201);
  const res = await signin(email).expect(201);
  return {
    email,
    userId: Number(res.body.user_id),
    as: as(String(res.body.access_token), org),
  };
};

interface Row {
  id: number;
  source: 'books' | 'security';
  user_id: number | null;
  user_name: string | null;
  user_email: string | null;
  action: string;
  subject: string;
  subject_id: number | null;
  summary: string;
  ip: string | null;
}
const auditLog = async (who: As, query: Record<string, unknown> = {}) => {
  const res = await who(
    http()
      .get('/audit-logs')
      .query({ pageSize: 100, ...query }),
  ).expect(200);
  return {
    rows: res.body.data as Row[],
    total: Number(res.body.pagination.total),
  };
};
const filterOptions = async (who: As) => {
  const res = await who(http().get('/audit-logs/filter-options')).expect(200);
  const keys = (list: { key: string }[]) => list.map((o) => o.key);
  return { subjects: keys(res.body.subjects), actions: keys(res.body.actions) };
};
const ofSource = (rows: Row[], source: Row['source']) =>
  rows.filter((row) => row.source === source);

let ownerEmail: string;
let ownerId: number;
let firstOrg: string;
let firstTenantId: number;
let secondTenantId: number;
let owner: As;
let ownerInSecond: As;
let member: Awaited<ReturnType<typeof addMember>>;
let other: As;

beforeAll(async () => {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleFixture.createNestApplication();
  // As behind one reverse proxy, so X-Forwarded-For carries the client.
  app.getHttpAdapter().getInstance().set('trust proxy', 1);
  await app.init();

  ownerEmail = uniqueEmail('audit-owner');
  await http()
    .post('/auth/signup')
    .send({
      firstName: 'Olive',
      lastName: 'Owner',
      email: ownerEmail,
      password: PASSWORD,
    })
    .expect(201);
  const session = await signin(ownerEmail).expect(201);
  const token = String(session.body.access_token);
  ownerId = Number(session.body.user_id);
  firstOrg = String(session.body.organization_id);
  owner = as(token, firstOrg);
  const build = await owner(http().post('/organization/build')).send({
    name: 'Audit first company',
    ...COMPANY,
  });
  expect([200, 201]).toContain(build.status);
  await waitForCompany(owner);

  const created = await owner(http().post('/workspaces'))
    .send({ name: 'Audit second company', ...COMPANY })
    .expect(200);
  const secondOrg = String(
    created.body.organization_id ?? created.body.organizationId,
  );
  ownerInSecond = as(token, secondOrg);
  await waitForCompany(ownerInSecond);
  firstTenantId = await tenantIdOf(firstOrg);
  secondTenantId = await tenantIdOf(secondOrg);
  expect(secondTenantId).not.toBe(firstTenantId);

  member = await addMember(owner, firstOrg);

  const shared = await signin('kk@kk.com', '1231231230').expect(201);
  other = as(
    String(shared.body.access_token),
    String(shared.body.organization_id),
  );
}, 600_000);

afterAll(async () => {
  await app.close();
});

describe('Audit log: companies are kept apart (e2e)', () => {
  it('shows an event only in the company it happened in', async () => {
    const invitee = uniqueEmail('audit-second');
    await ownerInSecond(http().patch('/invite'))
      .send({ email: invitee, roleId: STAFF_ROLE_ID })
      .expect(200);

    const invited = { subject: 'User', action: 'invited' };
    const second = await auditLog(ownerInSecond, invited);
    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]).toMatchObject({
      source: 'security',
      user_id: ownerId,
      summary: invitee,
    });
    // The first company has its own invite only.
    const first = await auditLog(owner, invited);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0].id).not.toBe(second.rows[0].id);
    const elsewhere = await auditLog(other, invited);
    expect(elsewhere.rows.map((r) => r.summary)).not.toContain(invitee);
  });

  it("shows a failed sign-in in the person's only company", async () => {
    await signin(member.email, 'not-the-password').expect(401);
    const query = { subject: 'SignIn', action: 'failed' };

    const { rows } = await auditLog(owner, query);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      user_id: member.userId,
      user_email: member.email,
    });
    expect((await auditLog(ownerInSecond, query)).total).toBe(0);
    const elsewhere = await auditLog(other, query);
    expect(elsewhere.rows.map((r) => r.user_id)).not.toContain(member.userId);
  });

  it('shows a failed sign-in of a person with two companies in neither', async () => {
    await signin(ownerEmail, 'not-the-password').expect(401);
    const stored = await ObAuthEvent.query().where({
      userId: ownerId,
      event: 'signin_failed',
    });
    expect(stored).toHaveLength(1);
    expect(stored[0].tenantId).toBeNull();

    const query = { userId: ownerId, subject: 'SignIn', action: 'failed' };
    for (const who of [owner, ownerInSecond, other]) {
      expect((await auditLog(who, query)).total).toBe(0);
    }
  });

  it('never returns an event tagged with another company', async () => {
    for (const [who, tenantId] of [
      [owner, firstTenantId],
      [ownerInSecond, secondTenantId],
    ] as Array<[As, number]>) {
      const rows = ofSource((await auditLog(who)).rows, 'security');
      expect(rows.length).toBeGreaterThan(0);
      const events = await ObAuthEvent.query().findByIds(rows.map((r) => r.id));
      expect(events).toHaveLength(rows.length);
      for (const event of events) {
        expect([tenantId, null]).toContain(event.tenantId);
      }
    }
  });

  it('refuses the audit log of a company the caller is not in', async () => {
    const res = await member.as(http().get('/audit-logs'));
    expect(res.status).toBe(403);
    const intruder = await signin('kk@kk.com', '1231231230').expect(201);
    const asIntruder = as(String(intruder.body.access_token), firstOrg);
    for (const path of ['/audit-logs', '/audit-logs/filter-options']) {
      const refused = await asIntruder(http().get(path));
      expect([401, 403]).toContain(refused.status);
    }
  });
});

describe('Audit log: who sees sign-in and security events (e2e)', () => {
  const expectBooksOnly = async (who: As) => {
    const { rows, total } = await auditLog(who);
    expect(rows.length).toBeGreaterThan(0);
    expect(ofSource(rows, 'security')).toEqual([]);
    const all = await auditLog(owner);
    expect(total).toBe(all.total - ofSource(all.rows, 'security').length);

    expect((await auditLog(who, { subject: 'SignIn' })).total).toBe(0);
    const options = await filterOptions(who);
    expect(options.subjects).toContain('Role');
    for (const subject of ['SignIn', 'TwoStep', 'Password', 'Session']) {
      expect(options.subjects).not.toContain(subject);
    }
    expect(options.actions).not.toContain('succeeded');
    await who(http().get('/ob/security/events')).expect(403);
  };

  it('an administrator does', async () => {
    const { rows } = await auditLog(owner);
    expect(ofSource(rows, 'security').length).toBeGreaterThan(0);
    const options = await filterOptions(owner);
    expect(options.subjects).toContain('SignIn');
    expect(options.actions).toContain('succeeded');
  });

  it('a role that may only view the audit log gets the other entries', async () => {
    const role = await owner(http().post('/roles'))
      .send({
        roleName: 'Audit viewer',
        roleDescription: 'e2e',
        permissions: [{ subject: 'AuditLog', ability: 'View', value: true }],
      })
      .expect(201);
    const viewer = await addMember(owner, firstOrg, Number(role.body.data.id));
    await expectBooksOnly(viewer.as);
  });

  it("an administrator's API key gets the other entries", async () => {
    const res = await owner(http().post('/api-keys/generate'))
      .send({ name: 'audit e2e' })
      .expect(201);
    await expectBooksOnly(as(String(res.body.key), firstOrg));
  });
});

describe('Audit log: paging and filters across both sources (e2e)', () => {
  // Far from any real entry, so the range holds these rows only.
  const range = { from: '2001-03-01', to: '2001-03-31' };
  const at = (minute: number) => new Date(Date.UTC(2001, 2, 10, 15, minute));
  const inTenant = async <T>(fn: () => Promise<T>): Promise<T> => {
    const cls = app.get(ClsService);
    return cls.runWith({ organizationId: firstOrg } as any, async () => {
      await cls.resolveProxyProviders();
      return fn();
    });
  };
  /** Newest first: `b` for the books, `s` for security, at minutes 6 to 0. */
  const EXPECTED = 'bsbssbs'.split('');

  beforeAll(async () => {
    const minutes = EXPECTED.map((kind, i) => ({ kind, minute: 6 - i }));
    for (const { kind, minute } of minutes.reverse()) {
      if (kind === 's') {
        await ObAuthEvent.query().insert({
          event: minute % 2 ? 'signin_succeeded' : 'mfa_enabled',
          userId: ownerId,
          tenantId: firstTenantId,
          ip: CLIENT_IP,
          createdAt: at(minute),
        } as any);
      } else {
        await inTenant(() =>
          app
            .get(AuditLog.name, { strict: false })()
            .query()
            .insert({
              action: 'created',
              subject: 'Item',
              subjectId: minute,
              userId: member.userId,
              createdAt: moment(at(minute)).format('YYYY-MM-DD HH:mm:ss'),
            }),
        );
      }
    }
  });

  const kinds = (rows: Row[]) => rows.map((r) => r.source[0]);

  it('lists both newest first', async () => {
    const { rows, total } = await auditLog(owner, range);
    expect(total).toBe(EXPECTED.length);
    expect(kinds(rows)).toEqual(EXPECTED);
  });

  it('pages without gaps or repeats', async () => {
    const all = (await auditLog(owner, range)).rows;
    const seen: Row[] = [];
    for (const page of [1, 2, 3, 4]) {
      const res = await auditLog(owner, { ...range, page, pageSize: 3 });
      expect(res.total).toBe(EXPECTED.length);
      expect(res.rows).toHaveLength([3, 3, 1, 0][page - 1]);
      seen.push(...res.rows);
    }
    expect(seen).toEqual(all);
    expect(new Set(seen.map((r) => `${r.source}-${r.id}`)).size).toBe(
      EXPECTED.length,
    );
  });

  it('refuses a page beyond the newest 10,000 entries', async () => {
    const get = (query: Record<string, unknown>) =>
      owner(http().get('/audit-logs').query(query));
    await get({ page: 100, pageSize: 100 }).expect(200);
    await get({ page: 101, pageSize: 100 }).expect(400);
    await get({ page: 501 }).expect(400);
  });

  it('filters by type, action, user and date', async () => {
    const count = async (query: Record<string, unknown>) => {
      const { rows, total } = await auditLog(owner, { ...range, ...query });
      expect(rows).toHaveLength(total);
      return kinds(rows).join('');
    };
    expect(await count({ subject: 'Item' })).toBe('bbb');
    expect(await count({ subject: 'SignIn' })).toBe('ss');
    expect(await count({ subject: ['Item', 'TwoStep'] })).toBe('bbsbs');
    expect(await count({ action: 'turned_on' })).toBe('ss');
    expect(await count({ subject: 'Item', action: 'turned_on' })).toBe('');
    expect(await count({ userId: ownerId })).toBe('ssss');
    expect(await count({ userId: member.userId })).toBe('bbb');
    expect(await count({ from: '2001-03-20' })).toBe('');
    expect(await count({ to: '2001-03-05' })).toBe('');
  });
});

describe('Audit log: what is recorded (e2e)', () => {
  it('the user and client address of an invoice', async () => {
    const customer = await owner(http().post('/customers'))
      .send({
        displayName: 'Audit customer',
        customerType: 'business',
        currencyCode: 'USD',
      })
      .expect(201);
    const accounts = await owner(http().get('/accounts')).expect(200);
    const income =
      accounts.body.accounts ?? accounts.body.data ?? accounts.body;
    const item = await owner(http().post('/items'))
      .send({
        name: 'Audit service',
        type: 'service',
        sellable: true,
        purchasable: false,
        sellPrice: 100,
        sellAccountId: income.find((a: any) => a.account_type === 'income').id,
      })
      .expect(201);
    const invoice = await owner(http().post('/sale-invoices'))
      .set('X-Forwarded-For', CLIENT_IP)
      .send({
        customerId: customer.body.id,
        invoiceDate: '2026-01-01',
        dueDate: '2026-02-01',
        invoiceNo: 'AUDIT-1',
        delivered: true,
        entries: [{ index: 1, itemId: item.body.id, quantity: 1, rate: 100 }],
      })
      .expect(201);

    const { rows } = await auditLog(owner, { subject: 'SaleInvoice' });
    const row = rows.find(
      (r) => r.action === 'Created' && r.subject_id === invoice.body.id,
    );
    expect(row).toMatchObject({
      source: 'books',
      user_id: ownerId,
      user_name: 'Olive Owner',
      user_email: ownerEmail,
      ip: CLIENT_IP,
    });
  });

  it('an account made inactive and active again', async () => {
    const createAccount = async (name: string) => {
      const res = await owner(http().post('/accounts'))
        .send({ name, accountType: 'expense', code: `A${Date.now() % 1e5}` })
        .expect(201);
      return Number(res.body.id ?? res.body.data?.id);
    };
    const id = await createAccount('Audit single');
    const bulkId = await createAccount('Audit bulk');
    const actions = async (accountId: number) =>
      (await auditLog(owner, { subject: 'Account' })).rows
        .filter((r) => r.subject_id === accountId)
        .map((r) => `${r.action} by ${r.user_id}`);

    const post = async (path: string, body = {}) => {
      const res = await owner(http().post(path)).send(body);
      expect([200, 201]).toContain(res.status);
    };
    await post(`/accounts/${id}/inactivate`);
    await post(`/accounts/${id}/activate`);
    await post('/accounts/bulk-inactivate', { ids: [bulkId] });

    expect(await actions(id)).toEqual([
      `Activated by ${ownerId}`,
      `Inactivated by ${ownerId}`,
      `Created by ${ownerId}`,
    ]);
    expect(await actions(bulkId)).toEqual([
      `Inactivated by ${ownerId}`,
      `Created by ${ownerId}`,
    ]);
  });

  it('keeps the entries of a removed user, labelled as such', async () => {
    const leaver = await addMember(owner, firstOrg);
    const users = await owner(http().get('/users')).expect(200);
    const row = users.body.find((u: any) => u.email === leaver.email);
    await owner(http().delete(`/users/${row.id}`)).expect(200);

    const { rows } = await auditLog(owner, { userId: leaver.userId });
    expect(rows.length).toBeGreaterThan(0);
    for (const entry of rows) {
      expect(entry.user_name).toBe('Former or removed user');
      expect(entry.user_email).toBeNull();
    }
  });
});

describe('GET /auth/account is not on the sign-in rate limit (e2e)', () => {
  const AUTH_LIMIT = 3;
  const GLOBAL_LIMIT = 12;
  let limited: INestApplication;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getOptionsToken())
      .useValue({
        throttlers: getAppThrottlers({
          globalTtl: 60000,
          globalLimit: GLOBAL_LIMIT,
          authTtl: 60000,
          authLimit: AUTH_LIMIT,
        }),
      })
      .compile();
    limited = moduleFixture.createNestApplication();
    await limited.init();
  });
  afterAll(async () => {
    await limited.close();
  });

  it('allows more reads than sign-ins, up to the global limit', async () => {
    const session = await signin(ownerEmail).expect(201);
    const send = () =>
      request(limited.getHttpServer())
        .get('/auth/account')
        .set('Authorization', `Bearer ${session.body.access_token}`)
        .set('organization-id', firstOrg);
    for (let i = 0; i < GLOBAL_LIMIT; i += 1) await send().expect(200);
    await send().expect(429);
  });

  it('still limits resending the confirmation message', async () => {
    const session = await signin(ownerEmail).expect(201);
    const statuses: number[] = [];
    for (let i = 0; i <= AUTH_LIMIT; i += 1) {
      const res = await request(limited.getHttpServer())
        .post('/auth/signup/verify/resend')
        .set('Authorization', `Bearer ${session.body.access_token}`)
        .set('organization-id', firstOrg);
      statuses.push(res.status);
    }
    expect(statuses.slice(0, AUTH_LIMIT)).not.toContain(429);
    expect(statuses[AUTH_LIMIT]).toBe(429);
  });
});
