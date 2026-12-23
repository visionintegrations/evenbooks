import request = require('supertest');
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import { AppModule } from '../src/modules/App/App.module';
import { AuthSocketAuthorizationService } from '../src/modules/Auth/commands/AuthSocketAuthorization.service';
import { TwoFactorService } from '../src/modules/Auth/two-factor/TwoFactor.service';
import { generateTotpCode } from '../src/modules/Auth/two-factor/totp';
import { SocketGateway } from '../src/modules/Socket/Socket.gateway';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';

/**
 * Evenbooks system admin, people across companies (docs/evenbooks/SYSTEM_ADMIN.md),
 * in the whole app against real databases: two built companies with one owner,
 * and people who belong to one or both of them.
 */
let app: NestExpressApplication;
let knex: Knex;

const PASSWORD = 'System-people-test-1';
const HOST = 'admin.example.com';
const IP = '203.0.113.7';
const VARIABLES = [
  'SYSTEM_ADMIN_EMAILS',
  'SYSTEM_ADMIN_HOST',
  'SYSTEM_ADMIN_ALLOWED_IPS',
  'EVENBOOKS_MAX_COMPANIES_PER_USER',
];
const savedEnv = VARIABLES.map((name) => [name, process.env[name]] as const);

interface User {
  id: number;
  email: string;
  token: string;
}
interface Company {
  tenantId: number;
  organizationId: string;
  roles: { admin: number; staff: number };
}
let admin: User;
let owner: User;
let first: Company;
let second: Company;

const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorType = (res: request.Response) => res.body?.errors?.[0]?.type;
const result = (res: request.Response) => [res.status, errorType(res)];
const newEmail = (name: string) =>
  `people-${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

const signinAs = (email: string) =>
  http().post('/api/auth/signin').send({ email, password: PASSWORD });

const signup = async (name: string): Promise<Omit<User, 'token'>> => {
  const email = newEmail(name);
  const res = await http()
    .post('/api/auth/signup')
    .send({ firstName: 'Test', lastName: name, email, password: PASSWORD })
    .expect(201);
  const id = Number(res.body.user_id);
  await knex('users').where({ id }).update({ verified: true });
  return { id, email };
};

/** The system admin needs two-factor, and a session from after its set-up. */
const signupAdmin = async (): Promise<User> => {
  const user = await signup('Admin');
  const twoFactor = app.get(TwoFactorService);
  const { secret } = await twoFactor.startSetup(user.id);
  await twoFactor.confirmSetup(user.id, generateTotpCode(secret));
  await knex('users_two_factor')
    .where({ userId: user.id })
    .update({ enabledAt: new Date(Date.now() - 60 * 1000) });

  const challenge = await signinAs(user.email).expect(201);
  const signedIn = await http()
    .post('/api/auth/signin/2fa')
    .send({
      challenge_token: challenge.body.challenge_token,
      code: generateTotpCode(secret, Date.now() + 30 * 1000),
    });
  expect(signedIn.body.access_token).toBeTruthy();
  return { ...user, token: String(signedIn.body.access_token) };
};

const asAdmin = (req: request.Test, headers: Record<string, string> = {}) =>
  req.set({
    Host: HOST,
    'X-Forwarded-For': IP,
    Authorization: `Bearer ${admin.token}`,
    ...headers,
  });
const get = (path: string, headers?: Record<string, string>) =>
  asAdmin(http().get(`/api/ob/system/${path}`), headers);
const put = (path: string, body: object = {}) =>
  asAdmin(http().put(`/api/ob/system/${path}`)).send(body);

const deactivate = (user: Omit<User, 'token'>, body: object = {}) =>
  put(`people/${user.id}/deactivate`, { confirm: user.email, ...body });
const activate = (user: Pick<User, 'id'>) => put(`people/${user.id}/activate`);
const setDefault = (user: Pick<User, 'id'>, companyId: number | null) =>
  put(`people/${user.id}/default-company`, { company_id: companyId });

const as = (user: Pick<User, 'token'>, company: Company, req: request.Test) =>
  req
    .set('Authorization', `Bearer ${user.token}`)
    .set('organization-id', company.organizationId);

const addCompany = async (name: string): Promise<Company> => {
  const res = await http()
    .post('/api/workspaces')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({
      name,
      baseCurrency: 'USD',
      location: 'US',
      language: 'en',
      fiscalYear: 'january',
      timezone: 'America/New_York',
    })
    .expect(200);
  const organizationId = String(res.body.organization_id);

  for (let i = 0; ; i++) {
    const job = await http()
      .get(`/api/workspaces/build/${res.body.job_id}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(200);
    if (job.body.is_completed) break;
    if (job.body.is_failed || i >= 300) {
      throw new Error(`not built: ${JSON.stringify(job.body)}`);
    }
    await sleep(1000);
  }
  const tenant = await knex('tenants').where({ organizationId }).first();
  const roles = await get(`companies/${tenant.id}/roles`).expect(200);
  const idOf = (isAdmin: boolean) =>
    Number(roles.body.roles.find((r: any) => r.is_admin === isAdmin).id);
  return {
    tenantId: Number(tenant.id),
    organizationId,
    roles: { admin: idOf(true), staff: idOf(false) },
  };
};

const invite = async (
  company: Company,
  email: string,
  role: keyof Company['roles'],
) => {
  const res = await as(owner, company, http().patch('/api/invite'))
    .send({ email, roleId: company.roles[role] })
    .expect(200);
  const { token } = await knex('user_invites')
    .where({ tenantId: company.tenantId, email })
    .first();
  return { token: String(token), id: Number(res.body.invited_user.id) };
};

type Person = User & { memberIds: number[] };

/** Somebody new who belongs to the companies, in this order. */
const person = async (
  companies: Company[],
  role: keyof Company['roles'] = 'staff',
): Promise<Person> => {
  const email = newEmail('Person');
  const [home, ...others] = companies;
  const invited = await invite(home, email, role);
  await http()
    .post(`/api/invite/accept/${invited.token}`)
    .send({ firstName: 'New', lastName: 'Person', password: PASSWORD })
    .expect(201);
  const { id } = await knex('users').where({ email }).first();
  const token = String((await signinAs(email).expect(201)).body.access_token);
  const memberIds = [invited.id];

  for (const company of others) {
    const next = await invite(company, email, role);
    await http()
      .post(`/api/invite/join/${next.token}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    memberIds.push(next.id);
  }
  return { id: Number(id), email, token, memberIds };
};

const loginOf = (user: Pick<User, 'id'>) =>
  knex('users').where({ id: user.id }).first();
const startsIn = async (user: User) =>
  String((await signinAs(user.email).expect(201)).body.organization_id);
const lastAudit = (action: string) =>
  knex('ob_system_audit')
    .where({ userId: admin.id, action })
    .orderBy('id', 'desc')
    .first();

beforeAll(async () => {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleFixture.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix('/api');
  app.set('trust proxy', 1);
  await app.init();
  knex = app.get<Knex>(SystemKnexConnection);

  admin = await signupAdmin();
  Object.assign(process.env, {
    SYSTEM_ADMIN_EMAILS: `${admin.id}:${admin.email}`,
    SYSTEM_ADMIN_HOST: HOST,
    SYSTEM_ADMIN_ALLOWED_IPS: `${IP}/32`,
    EVENBOOKS_MAX_COMPANIES_PER_USER: '0',
  });
  const user = await signup('Owner');
  const session = await signinAs(user.email).expect(201);
  owner = { ...user, token: String(session.body.access_token) };
  first = await addCompany('People First');
  second = await addCompany('People Second');
}, 600_000);

afterAll(async () => {
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await knex?.('ob_tenant_suspensions').del();
  await app?.close();
});

describe('System admin: people across companies (e2e)', () => {
  it('lists people with their companies, roles and default', async () => {
    const both = await person([first, second]);
    await invite(first, newEmail('Invited'), 'staff');

    const res = await get('people').expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const find = (id: number) =>
      res.body.people.find((row: any) => row.id === id);

    const company = (it: Company, name: string) => ({
      id: it.tenantId,
      name,
      state: 'active',
      is_owner: false,
      role: { id: it.roles.staff, name: 'Staff' },
      member_state: 'active',
    });
    expect(find(both.id)).toEqual({
      id: both.id,
      first_name: 'New',
      last_name: 'Person',
      email: both.email,
      email_confirmed: true,
      active: true,
      default_company_id: null,
      companies: [
        company(first, 'People First'),
        company(second, 'People Second'),
      ],
    });
    expect(find(owner.id).companies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: first.tenantId,
          is_owner: true,
          role: { id: first.roles.admin, name: 'Admin' },
        }),
        // The company of the sign-up was never set up.
        expect.objectContaining({
          state: 'not_set_up',
          role: null,
          member_state: 'unknown',
        }),
      ]),
    );
    // Somebody who was only invited is not a person yet.
    expect(
      res.body.people.filter((row: any) => /-Invited-/i.test(row.email)),
    ).toEqual([]);
    expect(res.text).not.toMatch(/password|token|secret/i);
  });

  it('lists the roles of a company', async () => {
    const res = await get(`companies/${first.tenantId}/roles`).expect(200);
    expect(res.body.roles).toEqual(
      expect.arrayContaining([
        { id: first.roles.admin, name: 'Admin', is_admin: true },
        { id: first.roles.staff, name: 'Staff', is_admin: false },
      ]),
    );
    expect(result(await get('companies/999999999/roles'))).toEqual([
      404,
      'COMPANY_NOT_FOUND',
    ]);
    const { tenantId } = await loginOf(owner);
    expect(result(await get(`companies/${tenantId}/roles`))).toEqual([
      409,
      'COMPANY_NOT_READY',
    ]);
  });

  it('answers anybody else like an unknown route', async () => {
    const someone = await person([first]);
    const Authorization = `Bearer ${owner.token}`;
    for (const path of ['people', `companies/${first.tenantId}/roles`]) {
      await get(path, { Authorization }).expect(404);
      await get(path, { Host: 'books.example.com' }).expect(404);
    }
    const writes: [string, object][] = [
      ['deactivate', { confirm: someone.email }],
      ['activate', {}],
      ['default-company', { company_id: first.tenantId }],
    ];
    for (const [action, body] of writes) {
      await put(`people/${someone.id}/${action}`, body)
        .set('Authorization', Authorization)
        .expect(404);
    }
    expect(await loginOf(someone)).toMatchObject({
      active: 1,
      defaultTenantId: null,
    });
  });

  it('ends the access of a deactivated login, and gives it back', async () => {
    const someone = await person([first, second]);
    const items = () => as(someone, first, http().get('/api/items'));
    const authorize = () =>
      app
        .get(AuthSocketAuthorizationService, { strict: false })
        .authorize(someone.token, first.organizationId);
    expect((await items()).status).not.toBe(401);
    await expect(authorize()).resolves.toMatchObject({ userId: someone.id });

    expect(result(await deactivate(someone, { confirm: 'no' }))).toEqual([
      400,
      'CONFIRMATION_MISMATCH',
    ]);
    expect((await loginOf(someone)).active).toBe(1);

    const gateway = app.get(SocketGateway, { strict: false });
    const room = jest.spyOn(gateway.server, 'in');
    let res: request.Response;
    try {
      res = await deactivate(someone, { reason: 'Left' }).expect(200);
      expect(room).toHaveBeenCalledWith(`user:${someone.id}`);
    } finally {
      room.mockRestore();
    }
    expect(res.body.person).toMatchObject({ id: someone.id, active: false });
    // The companies keep them as they were.
    expect(res.body.person.companies).toMatchObject([
      { member_state: 'active' },
      { member_state: 'active' },
    ]);
    expect(await lastAudit('people.deactivate')).toMatchObject({
      outcome: 'allowed',
      target: String(someone.id),
      reason: 'Left',
    });

    await items().expect(401);
    await expect(authorize()).rejects.toMatchObject({ status: 401 });
    const refused = await signinAs(someone.email);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.access_token).toBeUndefined();
    // Doing it again changes nothing.
    await deactivate(someone).expect(200);

    const back = await activate(someone).expect(200);
    expect(back.body.person).toMatchObject({ active: true });
    await sleep(1100); // Tokens are revoked by the second.
    const token = (await signinAs(someone.email).expect(201)).body.access_token;
    await as({ token }, first, http().get('/api/organization/current')).expect(
      200,
    );
    // The old session stays ended.
    await items().expect(401);
  });

  it('keeps a company from opening a login that the admin deactivated', async () => {
    const someone = await person([first]);
    const url = `/api/users/${someone.memberIds[0]}`;
    await deactivate(someone).expect(200);
    await as(owner, first, http().put(`${url}/inactivate`)).expect(200);
    await as(owner, first, http().put(`${url}/activate`)).expect(200);
    expect((await signinAs(someone.email)).status).toBeGreaterThanOrEqual(400);
    expect((await loginOf(someone)).active).toBe(0);

    // Nor by removing and inviting them again.
    await as(owner, first, http().delete(url)).expect(200);
    const { token } = await invite(first, someone.email, 'staff');
    const accepted = await http()
      .post(`/api/invite/accept/${token}`)
      .send({ firstName: 'New', lastName: 'Person', password: PASSWORD });
    expect(accepted.status).toBeGreaterThanOrEqual(400);
    expect(await knex('users').where({ email: someone.email })).toMatchObject([
      { id: someone.id, active: 0 },
    ]);
    expect((await signinAs(someone.email)).status).toBeGreaterThanOrEqual(400);

    // The admin still can.
    await activate(someone).expect(200);
    expect(await loginOf(someone)).toMatchObject({
      active: 1,
      deactivatedByOperatorAt: null,
    });
  });

  it('refuses your own login and one that does not exist', async () => {
    expect(result(await deactivate(admin))).toEqual([
      409,
      'CANNOT_DEACTIVATE_SELF',
    ]);
    expect((await loginOf(admin)).active).toBe(1);
    for (const id of [999999999, '1abc', 0]) {
      expect(result(await put(`people/${id}/activate`))).toEqual([
        404,
        'PERSON_NOT_FOUND',
      ]);
    }
  });

  it('refuses the last admin of a company who can sign in', async () => {
    const refused = [409, 'LAST_ADMIN_REQUIRED'];
    expect(result(await deactivate(owner))).toEqual(refused);

    // An Admin whose own login is deactivated does not count.
    const other = await person([first, second], 'admin');
    await deactivate(other).expect(200);
    expect(result(await deactivate(owner))).toEqual(refused);
    expect(await lastAudit('people.deactivate')).toMatchObject({
      outcome: 'refused',
      refusalCode: 'LAST_ADMIN_REQUIRED',
    });
    expect((await loginOf(owner)).active).toBe(1);
  });

  it.each(['demote', 'inactivate', 'delete'])(
    'keeps an admin when a company (%s) and the system admin act at once',
    async (action) => {
      const other = await person([first], 'admin');
      const url = `/api/users/${other.memberIds[0]}`;
      const change = {
        demote: () =>
          http().put(url).send({
            firstName: 'New',
            lastName: 'Person',
            email: other.email,
            roleId: first.roles.staff,
          }),
        inactivate: () => http().put(`${url}/inactivate`),
        delete: () => http().delete(url),
      }[action]!;

      // The system admin's side, held open after it took the company's lock.
      const trx = await knex.transaction();
      let pending: Promise<request.Response>;
      try {
        await trx('tenants').where({ id: first.tenantId }).forUpdate();
        await trx('users').where({ id: owner.id }).update({ active: false });
        pending = as(owner, first, change()).then((res) => res);
        await sleep(1500);
        await trx.commit();
        expect(result(await pending)).toEqual([400, 'LAST_ADMIN_REQUIRED']);
      } finally {
        if (!trx.isCompleted()) await trx.rollback();
        await knex('users').where({ id: owner.id }).update({ active: true });
      }
      await as(owner, first, change()).expect(200);
    },
  );

  describe('the default company', () => {
    it('is where they start, until it is cleared', async () => {
      const someone = await person([first, second]);
      expect(await startsIn(someone)).toBe(first.organizationId);

      const res = await setDefault(someone, second.tenantId).expect(200);
      expect(res.body.person.default_company_id).toBe(second.tenantId);
      expect(await startsIn(someone)).toBe(second.organizationId);

      const cleared = await setDefault(someone, null).expect(200);
      expect(cleared.body.person.default_company_id).toBeNull();
      expect(await startsIn(someone)).toBe(first.organizationId);
      expect(await lastAudit('people.clear_default_company')).toMatchObject({
        outcome: 'allowed',
        target: String(someone.id),
      });
    });

    it('must be one they can use', async () => {
      const someone = await person([first, second]);
      const own = (company: Company) =>
        http()
          .put('/api/workspaces/default')
          .set('Authorization', `Bearer ${someone.token}`)
          .send({ organizationId: company.organizationId });
      const NOT_USABLE = [409, 'COMPANY_NOT_USABLE'];
      const expectRefused = async (company: Company) => {
        expect(result(await setDefault(someone, company.tenantId))).toEqual(
          NOT_USABLE,
        );
        expect(result(await own(company))).toEqual(NOT_USABLE);
        expect((await loginOf(someone)).defaultTenantId).toBeNull();
      };

      // Deactivated by the company.
      const url = `/api/users/${someone.memberIds[1]}`;
      await as(owner, second, http().put(`${url}/inactivate`)).expect(200);
      await expectRefused(second);
      await as(owner, second, http().put(`${url}/activate`)).expect(200);

      // Suspended.
      await knex('ob_tenant_suspensions').insert({
        tenantId: second.tenantId,
        suspendedAt: new Date(),
        suspendedBy: admin.id,
        reason: 'Unpaid',
      });
      await expectRefused(second);
      await knex('ob_tenant_suspensions').del();

      await own(second).expect(200);
      expect(await startsIn(someone)).toBe(second.organizationId);
    });

    it('must be one they belong to, and their login open', async () => {
      const someone = await person([first]);
      expect(result(await setDefault(someone, second.tenantId))).toEqual([
        409,
        'COMPANY_NOT_USABLE',
      ]);
      expect(result(await setDefault(someone, 999999999))).toEqual([
        404,
        'COMPANY_NOT_FOUND',
      ]);
      expect(result(await put(`people/${someone.id}/default-company`))).toEqual(
        [404, 'COMPANY_NOT_FOUND'],
      );
      await deactivate(someone).expect(200);
      expect(result(await setDefault(someone, first.tenantId))).toEqual([
        409,
        'PERSON_INACTIVE',
      ]);
      await setDefault(someone, null).expect(200);
    });
  });
});
