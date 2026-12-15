import request = require('supertest');
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import { AppModule } from '../src/modules/App/App.module';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';

/**
 * Evenbooks M8 (design/m8-create-company.md): adding another company through
 * `POST /workspaces`. Workspace routes require a signed-in session; adding a
 * company needs a confirmed email, is limited per user
 * (EVENBOOKS_MAX_COMPANIES_PER_USER) and waits for the user's previous build.
 * The limit only stops new companies: the existing ones stay fully usable.
 */
let app: INestApplication;
let knex: Knex;

const PASSWORD = '1231231230';
// The shared e2e user (see init-app-test.ts): the owner of a built company.
const OWNER_EMAIL = 'kk@kk.com';

const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

const COMPANY = {
  baseCurrency: 'USD',
  location: 'US',
  language: 'en',
  fiscalYear: 'january',
  timezone: 'America/New_York',
};

type Session = { token: string; organizationId: string; userId: number };
let owner: Session;
let apiKey: string;
// The company added by the "adds a second company" test.
let added: { organizationId: string; jobId: string } | undefined;

const signin = async (email: string, password = PASSWORD): Promise<Session> => {
  const res = await http()
    .post('/auth/signin')
    .send({ email, password })
    .expect(201);
  return {
    token: String(res.body.access_token),
    organizationId: String(res.body.organization_id),
    userId: Number(res.body.user_id),
  };
};

const asSession = (s: Session, org?: string) => (req: request.Test) => {
  req.set('Authorization', `Bearer ${s.token}`);
  return org ? req.set('organization-id', org) : req;
};

const withKey = (req: request.Test) =>
  req
    .set('Authorization', `Bearer ${apiKey}`)
    .set('organization-id', owner.organizationId);

const errorType = (res: request.Response) => res.body?.errors?.[0]?.type;

const field = (body: any, snake: string, camel: string) =>
  body?.[snake] ?? body?.[camel];

const ownedCount = async (userId: number) => {
  const rows = await knex('user_tenants')
    .join('tenants', 'tenants.id', 'user_tenants.tenant_id')
    .where('user_tenants.user_id', userId)
    .where('user_tenants.role', 'owner')
    .where((q) =>
      q.whereNull('tenants.is_deleting').orWhere('tenants.is_deleting', false),
    )
    .count({ n: '*' });
  return Number(rows[0].n);
};

const withLimit = async (limit: string, run: () => Promise<void>) => {
  const before = process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
  process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = limit;
  try {
    await run();
  } finally {
    if (before === undefined)
      delete process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
    else process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = before;
  }
};

beforeAll(async () => {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleFixture.createNestApplication();
  await app.init();
  knex = app.get<Knex>(SystemKnexConnection);

  owner = await signin(OWNER_EMAIL);
  const key = await asSession(
    owner,
    owner.organizationId,
  )(http().post('/api-keys/generate'))
    .send({ name: 'M8 companies key' })
    .expect(201);
  apiKey = String(key.body.key);
});

afterAll(async () => {
  await app.close();
});

describe('Workspace routes require a signed-in session (e2e)', () => {
  const routes: Array<[string, () => request.Test]> = [
    ['GET /workspaces', () => http().get('/workspaces')],
    [
      'POST /workspaces',
      () =>
        http()
          .post('/workspaces')
          .send({ name: 'Key Co', ...COMPANY }),
    ],
    ['GET /workspaces/build/:jobId', () => http().get('/workspaces/build/1')],
    [
      'PUT /workspaces/default',
      () => http().put('/workspaces/default').send({ organizationId: 'x' }),
    ],
    [
      'DELETE /workspaces/:id',
      () => http().delete('/workspaces/not-a-company'),
    ],
    [
      'PUT /workspaces/:id/inactivate',
      () => http().put('/workspaces/not-a-company/inactivate'),
    ],
    [
      'PUT /workspaces/:id/activate',
      () => http().put('/workspaces/not-a-company/activate'),
    ],
  ];

  it.each(routes)('%s refuses an API key', async (_name, make) => {
    const before = await ownedCount(owner.userId);
    const res = await withKey(make());
    expect(res.status).toBe(403);
    expect(errorType(res)).toBe('SIGNED_IN_SESSION_REQUIRED');
    expect(await ownedCount(owner.userId)).toBe(before);
  });

  it('the same API key still works on company data routes', async () => {
    await withKey(http().get('/accounts')).expect(200);
  });

  it('GET /workspaces works from a signed-in session', async () => {
    const res = await asSession(owner)(http().get('/workspaces')).expect(200);
    const ids = res.body.map((w: any) =>
      field(w, 'organization_id', 'organizationId'),
    );
    expect(ids).toContain(owner.organizationId);
  });
});

describe('Adding another company (e2e)', () => {
  it('adds a second company, builds it and makes the creator its owner and admin', async () => {
    const res = await asSession(owner)(http().post('/workspaces'))
      .send({ name: 'M8 Added Company', ...COMPANY })
      .expect(200);
    const organizationId = String(
      field(res.body, 'organization_id', 'organizationId'),
    );
    const jobId = String(field(res.body, 'job_id', 'jobId'));
    expect(organizationId).not.toBe(owner.organizationId);
    added = { organizationId, jobId };

    let job: any;
    for (let i = 0; i < 150; i++) {
      job = (
        await asSession(owner)(http().get(`/workspaces/build/${jobId}`)).expect(
          200,
        )
      ).body;
      if (field(job, 'is_failed', 'isFailed'))
        throw new Error(`build failed: ${JSON.stringify(job)}`);
      if (field(job, 'is_completed', 'isCompleted')) break;
      await sleep(2000);
    }
    expect(field(job, 'is_completed', 'isCompleted')).toBe(true);

    const list = await asSession(owner)(http().get('/workspaces')).expect(200);
    const row = list.body.find(
      (w: any) =>
        field(w, 'organization_id', 'organizationId') === organizationId,
    );
    expect(row).toBeTruthy();
    expect(row.role).toBe('owner');
    expect(field(row, 'is_ready', 'isReady')).toBe(true);

    // Switching in: tenant calls with the new organization-id work.
    await asSession(owner, organizationId)(http().get('/accounts')).expect(200);
    const users = await asSession(
      owner,
      organizationId,
    )(http().get('/users')).expect(200);
    expect(users.body.some((u: any) => u.email === OWNER_EMAIL)).toBe(true);
  }, 600_000);

  it('another user cannot see the build or enter the company', async () => {
    expect(added).toBeTruthy();
    const email = uniqueEmail('m8-companies-other');
    await http()
      .post('/auth/signup')
      .send({ firstName: 'Other', lastName: 'User', email, password: PASSWORD })
      .expect(201);
    const other = await signin(email);
    await asSession(other)(
      http().get(`/workspaces/build/${added!.jobId}`),
    ).expect(404);
    const res = await asSession(
      other,
      added!.organizationId,
    )(http().get('/accounts'));
    expect([401, 403]).toContain(res.status);
  });

  it('refuses a user whose email is not confirmed', async () => {
    const email = uniqueEmail('m8-companies-unconfirmed');
    await http()
      .post('/auth/signup')
      .send({
        firstName: 'Un',
        lastName: 'Confirmed',
        email,
        password: PASSWORD,
      })
      .expect(201);
    const user = await signin(email);
    await knex('users').where({ id: user.userId }).update({ verified: false });
    try {
      const res = await asSession(user)(http().post('/workspaces')).send({
        name: 'M8 Unconfirmed Co',
        ...COMPANY,
      });
      expect(res.status).toBe(400);
      expect(errorType(res)).toBe('EMAIL_NOT_CONFIRMED');
    } finally {
      await knex('users').where({ id: user.userId }).update({ verified: true });
    }
  });

  it('refuses while another owned company is still being built', async () => {
    expect(added).toBeTruthy();
    const tenant = await knex('tenants')
      .where({ organization_id: added!.organizationId })
      .first();
    expect(tenant.builtAt ?? tenant.built_at).toBeTruthy();
    await knex('tenants')
      .where({ id: tenant.id })
      .update({ built_at: null, build_job_id: 'm8-companies-test' });
    try {
      const before = await ownedCount(owner.userId);
      const res = await asSession(owner)(http().post('/workspaces')).send({
        name: 'M8 Second Build Co',
        ...COMPANY,
      });
      expect(res.status).toBe(400);
      expect(errorType(res)).toBe('COMPANY_BUILD_IN_PROGRESS');
      expect(await ownedCount(owner.userId)).toBe(before);
    } finally {
      await knex('tenants')
        .where({ id: tenant.id })
        .update({
          built_at: tenant.builtAt ?? tenant.built_at ?? null,
          build_job_id: tenant.buildJobId ?? tenant.build_job_id ?? null,
        });
    }
  });

  it('refuses a new company over the limit, while every existing company stays usable', async () => {
    expect(added).toBeTruthy();
    const owned = await ownedCount(owner.userId);
    expect(owned).toBeGreaterThanOrEqual(2);
    // One below what the user already owns: the user is over the limit.
    await withLimit(String(owned - 1), async () => {
      const res = await asSession(owner)(http().post('/workspaces')).send({
        name: 'M8 Over Limit Co',
        ...COMPANY,
      });
      expect(res.status).toBe(400);
      expect(errorType(res)).toBe('COMPANY_LIMIT_REACHED');
      expect(await ownedCount(owner.userId)).toBe(owned);

      // Listing, build status and switching between companies still work.
      const list = await asSession(owner)(http().get('/workspaces')).expect(
        200,
      );
      const ids = list.body.map((w: any) =>
        field(w, 'organization_id', 'organizationId'),
      );
      expect(ids).toEqual(
        expect.arrayContaining([owner.organizationId, added!.organizationId]),
      );
      await asSession(owner)(
        http().get(`/workspaces/build/${added!.jobId}`),
      ).expect(200);
      await asSession(
        owner,
        owner.organizationId,
      )(http().get('/accounts')).expect(200);
      await asSession(
        owner,
        added!.organizationId,
      )(http().get('/accounts')).expect(200);
    });
  });
  it('two concurrent creates one below the limit: exactly one company is added', async () => {
    const owned = await ownedCount(owner.userId);
    await withLimit(String(owned + 1), async () => {
      const send = (n: number) =>
        asSession(owner)(http().post('/workspaces')).send({
          name: `M8 Concurrent Co ${n}`,
          ...COMPANY,
        });
      const results = await Promise.all([send(1), send(2)]);
      const ok = results.filter((r) => r.status === 200);
      const refused = results.filter((r) => r.status !== 200);
      expect(ok).toHaveLength(1);
      expect(refused).toHaveLength(1);
      // Refused by the limit after the first create, or at once while the
      // first one still holds the per-user lock.
      expect([400, 409]).toContain(refused[0].status);
      expect([
        'COMPANY_LIMIT_REACHED',
        'COMPANY_BUILD_IN_PROGRESS',
        'COMPANY_CREATE_BUSY',
      ]).toContain(errorType(refused[0]));
      expect(await ownedCount(owner.userId)).toBe(owned + 1);

      // Let the added company finish building before the app closes.
      const jobId = String(field(ok[0].body, 'job_id', 'jobId'));
      for (let i = 0; i < 150; i++) {
        const job = (
          await asSession(owner)(http().get(`/workspaces/build/${jobId}`))
        ).body;
        if (
          field(job, 'is_completed', 'isCompleted') ||
          field(job, 'is_failed', 'isFailed')
        )
          break;
        await sleep(2000);
      }
    });
  }, 600_000);
});
