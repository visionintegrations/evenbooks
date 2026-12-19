import request = require('supertest');
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { AppModule } from '../src/modules/App/App.module';
import { AuthSignupService } from '../src/modules/Auth/commands/AuthSignup.service';
import { TwoFactorService } from '../src/modules/Auth/two-factor/TwoFactor.service';
import { generateTotpCode } from '../src/modules/Auth/two-factor/totp';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { tenancyDatabaseConnectionFactory } from '../src/modules/Tenancy/TenancyDB/TenancyDB.module';
import { SystemAdminAuditService } from '../src/modules/ob/SystemAdmin/SystemAdminAudit.service';

/**
 * Evenbooks system admin (docs/evenbooks/SYSTEM_ADMIN.md), in the whole app
 * against a real database: the allowed and refused answers, the audit table
 * and the migrations, that no company database is opened, and the company
 * creation switch on every way to create a company.
 */
let app: NestExpressApplication;
let knex: Knex;
const opened: string[] = [];
const spies: jest.SpyInstance[] = [];
let statusDir: string;

const migration = require('../src/database/system/migrations/20261222000001_ob_system_audit.js');
const settingsMigration = require('../src/database/system/migrations/20261223000001_ob_system_settings.js');

const PASSWORD = 'System-admin-test-1';
const HOST = 'admin.example.com';
const IP = '203.0.113.7';
const VARIABLES = [
  'SYSTEM_ADMIN_EMAILS',
  'SYSTEM_ADMIN_HOST',
  'SYSTEM_ADMIN_ALLOWED_IPS',
  'SYSTEM_BACKUP_STATUS_FILE',
  'EVENBOOKS_VERSION',
];
const savedEnv = VARIABLES.map((name) => [name, process.env[name]] as const);

type User = {
  id: number;
  email: string;
  tenantId: number;
  organizationId: string;
  token: string;
};
let admin: User;

const http = () => request(app.getHttpServer());

const setTwoFactorSince = (userId: number, ms: number) =>
  knex('users_two_factor')
    .where({ userId })
    .update({ enabledAt: new Date(ms) });

const signup = async (): Promise<User> => {
  const email = `system-admin-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const res = await http()
    .post('/api/auth/signup')
    .send({ firstName: 'Test', lastName: 'Admin', email, password: PASSWORD })
    .expect(201);
  const id = Number(res.body.user_id);
  await knex('users').where({ id }).update({ verified: true });

  const twoFactor = app.get(TwoFactorService);
  const { secret } = await twoFactor.startSetup(id);
  await twoFactor.confirmSetup(id, generateTotpCode(secret));
  // The session must be from a later second than the set-up.
  await setTwoFactorSince(id, Date.now() - 60 * 1000);

  const first = await http()
    .post('/api/auth/signin')
    .send({ email, password: PASSWORD })
    .expect(201);
  const signedIn = await http()
    .post('/api/auth/signin/2fa')
    .send({
      challenge_token: first.body.challenge_token,
      code: generateTotpCode(secret, Date.now() + 30 * 1000),
    })
    .expect((r) => expect(r.body.access_token).toBeTruthy());

  return {
    id,
    email,
    tenantId: Number(res.body.tenant_id),
    organizationId: String(res.body.organization_id),
    token: String(signedIn.body.access_token),
  };
};

const get = (path: string, headers: Record<string, string> = {}) =>
  http()
    .get(path)
    .set({
      Host: HOST,
      'X-Forwarded-For': IP,
      Authorization: `Bearer ${admin.token}`,
      'organization-id': admin.organizationId,
      ...headers,
    });

const put = (path: string, body: object) =>
  http()
    .put(path)
    .set({
      Host: HOST,
      'X-Forwarded-For': IP,
      Authorization: `Bearer ${admin.token}`,
    })
    .send(body);

const auditRows = (where: object = {}) =>
  knex('ob_system_audit')
    .where({ userId: admin.id, ...where })
    .orderBy('id');

beforeAll(async () => {
  // Every database connection of the app goes through one of these driver calls.
  for (const driver of [require('mysql'), require('mysql2')]) {
    const connect = driver.createConnection;
    spies.push(
      jest
        .spyOn(driver, 'createConnection')
        .mockImplementation((config: any) => {
          opened.push(String(config?.database));
          return connect(config);
        }),
    );
  }

  statusDir = mkdtempSync(join(tmpdir(), 'eb-system-admin-'));
  const statusFile = join(statusDir, 'status.json');
  writeFileSync(
    statusFile,
    JSON.stringify({
      format: 'evenbooks-backup-status',
      format_version: 1,
      result: 'success',
      finished_at: '2026-01-02T03:04:05Z',
      size_bytes: 2048,
    }),
  );
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleFixture.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix('/api');
  app.set('trust proxy', 1);
  await app.init();
  knex = app.get<Knex>(SystemKnexConnection);

  admin = await signup();
  Object.assign(process.env, {
    SYSTEM_ADMIN_EMAILS: `${admin.id}:${admin.email}`,
    SYSTEM_ADMIN_HOST: HOST,
    SYSTEM_ADMIN_ALLOWED_IPS: `${IP}/32`,
    SYSTEM_BACKUP_STATUS_FILE: statusFile,
    EVENBOOKS_VERSION: '1.2.3-test',
  });
});

afterAll(async () => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // The other suites share this database: company creation must be open.
  await knex?.('ob_system_settings').del();
  spies.forEach((spy) => spy.mockRestore());
  if (statusDir) rmSync(statusDir, { recursive: true, force: true });
  await app?.close();
});

describe('System admin API (e2e)', () => {
  it('lists the companies from the system database only', async () => {
    const res = await get('/api/ob/system/companies').expect(200);
    const company = res.body.companies.find(
      (row: any) => row.id === admin.tenantId,
    );
    expect(company).toMatchObject({
      id: admin.tenantId,
      name: null,
      member_count: 1,
      last_sign_in_at: expect.any(String),
      state: 'not_set_up',
    });
    // A company made by sign-up has no date of its own: one is taken from the
    // membership or user rows.
    const tenantRow = await knex('tenants')
      .where({ id: admin.tenantId })
      .first();
    expect(tenantRow.created_at ?? null).toBeNull();
    expect(Number.isNaN(Date.parse(company.created_at))).toBe(false);
    const allowed = [
      'id',
      'name',
      'created_at',
      'member_count',
      'last_sign_in_at',
      'state',
    ];
    for (const row of res.body.companies) {
      expect(allowed).toEqual(expect.arrayContaining(Object.keys(row)));
    }
  });

  it('leaves the creation date empty when the system database has none', async () => {
    const memberships = await knex('user_tenants')
      .where({ tenant_id: admin.tenantId })
      .select('id', 'created_at');
    const users = await knex('users')
      .where({ tenant_id: admin.tenantId })
      .select('id', 'created_at');
    const plans = await knex('subscription_plan_subscriptions')
      .where({ tenant_id: admin.tenantId })
      .select('id', 'created_at');
    await knex('user_tenants')
      .where({ tenant_id: admin.tenantId })
      .update({ created_at: null });
    await knex('users')
      .where({ tenant_id: admin.tenantId })
      .update({ created_at: null });
    await knex('subscription_plan_subscriptions')
      .where({ tenant_id: admin.tenantId })
      .update({ created_at: null });
    try {
      const res = await get('/api/ob/system/companies').expect(200);
      const company = res.body.companies.find(
        (row: any) => row.id === admin.tenantId,
      );
      expect(company.created_at).toBeNull();
    } finally {
      for (const row of memberships)
        await knex('user_tenants')
          .where({ id: row.id })
          .update({ created_at: row.created_at ?? knex.raw('NULL') });
      for (const row of plans)
        await knex('subscription_plan_subscriptions')
          .where({ id: row.id })
          .update({ created_at: row.created_at ?? knex.raw('NULL') });
      for (const row of users)
        await knex('users')
          .where({ id: row.id })
          .update({ created_at: row.created_at ?? knex.raw('NULL') });
    }
  });

  it('shows the version, the migrations and the last backup', async () => {
    const res = await get('/api/ob/system/status').expect(200);

    expect(res.body).toEqual({
      version: '1.2.3-test',
      migrations: {
        state: 'up_to_date',
        applied_count: expect.any(Number),
        pending_count: 0,
      },
      last_backup: {
        result: 'success',
        finished_at: '2026-01-02T03:04:05.000Z',
        size_bytes: 2048,
      },
    });
    expect(res.body.migrations.applied_count).toBeGreaterThan(0);
  });

  it('opens no company database', async () => {
    const prefix = app.get(ConfigService).get('tenantDatabase.dbNamePrefix');
    const companies = () => opened.filter((name) => name.startsWith(prefix));
    opened.length = 0;

    await get('/api/ob/system/companies').expect(200);
    await get('/api/ob/system/status').expect(200);
    await get('/api/ob/system/status', { Host: 'books.example.com' }).expect(
      404,
    );
    expect(companies()).toEqual([]);

    // The check sees a company connection when there is one.
    const cls = app.get(ClsService);
    const tenantKnex = await cls.run(async () => {
      cls.set('organizationId', 'no-such-company');
      return (
        await tenancyDatabaseConnectionFactory(app.get(ConfigService), cls)
      )() as Knex;
    });
    await expect(tenantKnex.raw('select 1')).rejects.toThrow();
    await tenantKnex.destroy();
    expect(companies()).toEqual([`${prefix}no-such-company`]);
  });

  it('answers a refused request like an unknown route', async () => {
    const refused: Record<string, string>[] = [
      { Host: 'books.example.com' },
      { 'X-Forwarded-For': '198.51.100.1' },
      { Authorization: '' },
    ];
    for (const headers of refused) {
      for (const name of ['companies', 'status']) {
        const real = await get(`/api/ob/system/${name}`, headers);
        const unknown = await get(`/api/ob/nothing/${name}`, headers);

        expect(real.status).toBe(404);
        expect(real.status).toBe(unknown.status);
        expect(real.text.replace('/system/', '/nothing/')).toBe(unknown.text);
        expect(Object.keys(real.headers).sort()).toEqual(
          Object.keys(unknown.headers).sort(),
        );
      }
    }
  });

  it('refuses a session from before two-factor was set up', async () => {
    await get('/api/ob/system/status').expect(200);
    try {
      await setTwoFactorSince(admin.id, Date.now() + 60 * 1000);
      await get('/api/ob/system/status').expect(404);
    } finally {
      await setTwoFactorSince(admin.id, Date.now() - 60 * 60 * 1000);
    }
    await get('/api/ob/system/status').expect(200);
  });

  it('records uses, and a repeated refusal once', async () => {
    const uses = await auditRows({ outcome: 'allowed' });
    expect(uses.map((row) => row.action)).toEqual(
      expect.arrayContaining(['companies.list', 'status.view']),
    );
    expect(uses[0]).toMatchObject({ email: admin.email, ip: IP });

    // A second server instance has its own memory: the unique key in the
    // database keeps the row single.
    const actor = { userId: admin.id, email: admin.email, ip: IP };
    const other = () =>
      new SystemAdminAuditService(
        app.get('ObSystemAudit', { strict: false }) as any,
      );
    const admins = new Set([admin.id]);
    await other().recordRefusal(actor, 'no_two_factor', admins);
    await other().recordRefusal(actor, 'no_two_factor', admins);

    const rows = await auditRows({
      outcome: 'refused',
      reason: 'no_two_factor',
    });
    // Two when the clock hour changed in between.
    const keys = rows.map((row) => row.throttleKey);
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(rows.length);
    expect(rows.length).toBeLessThanOrEqual(2);
  });

  describe('the company creation switch', () => {
    const PATH = '/api/ob/system/company-creation';
    const errorType = (res: request.Response) => res.body?.errors?.[0]?.type;
    const newEmail = () =>
      `creation-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
    const person = (email = newEmail()) => ({
      firstName: 'Test',
      lastName: 'Person',
      email,
    });
    const tenantCount = async () =>
      Number((await knex('tenants').count({ n: '*' }))[0].n);

    const signUp = () =>
      http()
        .post('/api/auth/signup')
        .send({ ...person(), password: PASSWORD });
    const googleSignUp = () => {
      const cls = app.get(ClsService);
      return cls.run(() =>
        app
          .get(AuthSignupService, { strict: false })
          .signUpWithGoogle({ ...person(), googleId: newEmail() }),
      );
    };
    const addCompany = () =>
      http()
        .post('/api/workspaces')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          name: 'Second company',
          baseCurrency: 'USD',
          location: 'US',
          language: 'en',
          fiscalYear: 'january',
          timezone: 'America/New_York',
        });
    const signupDisabled = async () =>
      (await http().get('/api/auth/meta').expect(200)).body.signup_disabled;

    const expectAllRefused = async (
      signup: [number, string],
      company: [number, string],
    ) => {
      const before = await tenantCount();
      const signedUp = await signUp();
      expect([signedUp.status, errorType(signedUp)]).toEqual(signup);
      await expect(googleSignUp()).rejects.toMatchObject({
        errorType: signup[1],
      });
      const added = await addCompany();
      expect([added.status, errorType(added)]).toEqual(company);
      expect(await tenantCount()).toBe(before);
      expect(await signupDisabled()).toBe(true);
    };
    const CLOSED: [[number, string], [number, string]] = [
      [400, 'SIGNUP_RESTRICTED_NOT_ALLOWED'],
      [403, 'COMPANY_CREATION_CLOSED'],
    ];
    const UNAVAILABLE: [number, string] = [503, 'COMPANY_CREATION_UNAVAILABLE'];

    beforeEach(() => knex('ob_system_settings').del());
    afterEach(() => settingsMigration.up(knex));

    it('is open until it is set', async () => {
      const res = await get(PATH).expect(200);
      expect(res.body).toEqual({
        state: 'open',
        setting: 'open',
        forced_by_env: false,
        has_exceptions: false,
      });
      expect(await signupDisabled()).toBe(false);
      await signUp().expect(201);
      expect((await googleSignUp()).id).toBeTruthy();
    });

    it('closes every way to create a company, and opens them again', async () => {
      const closed = await put(PATH, { state: 'closed', reason: 'Full' });
      expect(closed.status).toBe(200);
      expect(closed.body).toMatchObject({ state: 'closed', setting: 'closed' });
      await expectAllRefused(...CLOSED);

      await put(PATH, { state: 'open', reason: 'Room again' }).expect(200);
      expect(await signupDisabled()).toBe(false);
      await signUp().expect(201);

      const rows = await auditRows({ action: 'company_creation.set' });
      expect(rows.slice(-2)).toMatchObject([
        { outcome: 'allowed', target: 'closed', reason: 'Full' },
        { outcome: 'allowed', target: 'open', reason: 'Room again' },
      ]);
    });

    it('records a refused change', async () => {
      const res = await put(PATH, { state: 'closed' }).expect(400);
      expect(errorType(res)).toBe('REASON_REQUIRED');

      const rows = await auditRows({ refusalCode: 'REASON_REQUIRED' });
      expect(rows).toMatchObject([
        { outcome: 'refused', target: 'closed', reason: null },
      ]);
      expect(await signupDisabled()).toBe(false);
    });

    it('still lets an invited user into an existing company', async () => {
      // The shared e2e user (see init-app-test.ts): owner of a built company.
      const owner = await http()
        .post('/api/auth/signin')
        .send({ email: 'kk@kk.com', password: '1231231230' })
        .expect(201);
      await put(PATH, { state: 'closed', reason: 'Full' }).expect(200);

      const email = newEmail();
      await http()
        .patch('/api/invite')
        .set('Authorization', `Bearer ${owner.body.access_token}`)
        .set('organization-id', owner.body.organization_id)
        .send({ email, roleId: 1 })
        .expect(200);
      const invite = await knex('user_invites').where({ email }).first();
      const before = await tenantCount();

      const accepted = await http()
        .post(`/api/invite/accept/${invite.token}`)
        .send({ firstName: 'Test', lastName: 'Member', password: PASSWORD });
      expect(accepted.status).toBeLessThan(300);
      const signedIn = await http()
        .post('/api/auth/signin')
        .send({ email, password: PASSWORD })
        .expect(201);
      expect(signedIn.body.organization_id).toBe(owner.body.organization_id);
      expect(await tenantCount()).toBe(before);
    });

    it('stays closed when the environment says so', async () => {
      await put(PATH, { state: 'open', reason: 'Room' }).expect(200);
      // What SIGNUP_DISABLED=true sets at start-up.
      const restrictions = app.get(ConfigService).get('signupRestrictions');
      restrictions.disabled = true;
      try {
        expect((await get(PATH).expect(200)).body).toMatchObject({
          state: 'closed',
          setting: 'open',
          forced_by_env: true,
        });
        const res = await put(PATH, { state: 'open', reason: 'Room' });
        expect([res.status, errorType(res)]).toEqual([409, 'FORCED_BY_ENV']);
        await expectAllRefused(...CLOSED);
      } finally {
        restrictions.disabled = false;
      }
      expect(await signupDisabled()).toBe(false);
    });

    it('refuses when the setting cannot be read; the migration is repeatable', async () => {
      await settingsMigration.down(knex);
      await expectAllRefused(UNAVAILABLE, UNAVAILABLE);

      await settingsMigration.up(knex);
      await settingsMigration.up(knex);
      await put(PATH, { state: 'open', reason: 'Back' }).expect(200);
      await signUp().expect(201);
    });
  });

  // Last: it replaces the audit table.
  it('runs the migration down and up, and up again without harm', async () => {
    const exists = () =>
      auditRows().then(
        () => true,
        () => false,
      );
    expect(await exists()).toBe(true);
    await migration.down(knex);
    try {
      expect(await exists()).toBe(false);
      await get('/api/ob/system/status').expect(404);
    } finally {
      await migration.up(knex);
      await settingsMigration.up(knex);
    }
    expect(await exists()).toBe(true);
    await get('/api/ob/system/status').expect(200);
    await migration.up(knex);
    expect(await auditRows()).toHaveLength(1);
  });
});
