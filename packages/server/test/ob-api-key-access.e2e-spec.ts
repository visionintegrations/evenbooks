import request = require('supertest');
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import { AppModule } from '../src/modules/App/App.module';
import { SystemUser } from '../src/modules/System/models/SystemUser';
import { TenantModel } from '../src/modules/System/models/TenantModel';
import { UserTenant } from '../src/modules/System/models/UserTenant.model';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { TwoFactorService } from '../src/modules/Auth/two-factor/TwoFactor.service';
import { generateTotpCode } from '../src/modules/Auth/two-factor/totp';

/**
 * Evenbooks M8c: an API key acts as the user who created it. It stops working
 * when that user is made inactive, leaves the company, or has their sessions
 * ended ("sign out everywhere", password reset, two-step turned off or reset
 * by an administrator). A password change keeps them (see ob-members). Only
 * administrators manage the company's keys.
 */
let app: INestApplication;

const PASSWORD = 'M8c-test-password-1';
// The shared e2e user (see init-app-test.ts): the owner of a built company.
const ADMIN_EMAIL = 'kk@kk.com';
const ADMIN_PASSWORD = '1231231230';
// Seeded roles: 1 is the administrator role, 2 the staff role (no `manage all`).
const ADMIN_ROLE_ID = 1;
const STAFF_ROLE_ID = 2;

const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

let admin: { token: string; organizationId: string };

const signinToken = async (email: string, password = PASSWORD) => {
  const res = await http()
    .post('/auth/signin')
    .send({ email, password })
    .expect(201);
  expect(res.body.access_token).toBeTruthy();
  return String(res.body.access_token);
};

const asAdmin = (req: request.Test) =>
  req
    .set('Authorization', `Bearer ${admin.token}`)
    .set('organization-id', admin.organizationId);

const asUser = (token: string) => (req: request.Test) =>
  req
    .set('Authorization', `Bearer ${token}`)
    .set('organization-id', admin.organizationId);

/** Invites a member into the admin's company, accepts, and signs them in. */
const inviteMember = async (prefix: string, roleId = ADMIN_ROLE_ID) => {
  const email = uniqueEmail(prefix);
  await asAdmin(http().patch('/invite')).send({ email, roleId }).expect(200);
  const knex = app.get<Knex>(SystemKnexConnection);
  const invite = await knex('user_invites').where({ email }).first();
  await http()
    .post(`/invite/accept/${invite.token}`)
    .send({ firstName: 'Member', lastName: 'User', password: PASSWORD })
    .expect(201);
  const user = await app
    .get<typeof SystemUser>(SystemUser.name)
    .query()
    .findOne({ email });
  const token = await signinToken(email);
  return { email, userId: user.id, token };
};

const createKey = async (token: string) => {
  const res = await asUser(token)(http().post('/api-keys/generate'))
    .send({ name: 'M8c key' })
    .expect(201);
  expect(res.body.key).toBeTruthy();
  return String(res.body.key);
};

/** A data request made with the API key alone (no organization header). */
const withKey = (key: string) =>
  http().get('/accounts').set('Authorization', `Bearer ${key}`);

const tenantUserIdOf = async (email: string): Promise<number> => {
  const res = await asAdmin(http().get('/users')).expect(200);
  const row = res.body.find((u: any) => u.email === email);
  expect(row).toBeTruthy();
  return Number(row.id);
};

beforeAll(async () => {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  app = moduleFixture.createNestApplication();
  await app.init();

  const res = await http()
    .post('/auth/signin')
    .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
    .expect(201);
  admin = {
    token: String(res.body.access_token),
    organizationId: String(res.body.organization_id),
  };
});

afterAll(async () => {
  await app.close();
});

describe('API keys follow the user who created them (e2e)', () => {
  it('a key of an active member works', async () => {
    const member = await inviteMember('m8c-key-active');
    const key = await createKey(member.token);
    await withKey(key).expect(200);
  });

  it('refuses a key of a member who was made inactive', async () => {
    const member = await inviteMember('m8c-key-inactive');
    const key = await createKey(member.token);
    await withKey(key).expect(200);

    const tenantUserId = await tenantUserIdOf(member.email);
    await asAdmin(http().put(`/users/${tenantUserId}/inactivate`)).expect(200);

    await withKey(key).expect(401);
  });

  it('refuses a key of a user who is no longer a member of the company', async () => {
    const member = await inviteMember('m8c-key-removed');
    const key = await createKey(member.token);
    await withKey(key).expect(200);

    const tenant = await TenantModel.query().findOne({
      organizationId: admin.organizationId,
    });
    await app
      .get<typeof UserTenant>(UserTenant.name)
      .query()
      .where({ userId: member.userId, tenantId: tenant.id })
      .delete();

    await withKey(key).expect(401);
  });

  it('refuses a key of a member who was deleted from the company', async () => {
    const member = await inviteMember('m8c-key-deleted');
    const key = await createKey(member.token);
    await withKey(key).expect(200);

    const tenantUserId = await tenantUserIdOf(member.email);
    await asAdmin(http().delete(`/users/${tenantUserId}`)).expect(200);

    await withKey(key).expect(401);
    const keys = await app
      .get<Knex>(SystemKnexConnection)('api_keys')
      .where({ user_id: member.userId })
      .whereNull('revoked_at');
    expect(keys).toHaveLength(0);
  });

  it('refuses a key created before "sign out everywhere", and accepts one created after', async () => {
    const member = await inviteMember('m8c-key-signout');
    const key = await createKey(member.token);
    await withKey(key).expect(200);
    await sleep(1100);

    await asUser(member.token)(http().post('/ob/auth/sessions/revoke')).expect(
      200,
    );

    await withKey(key).expect(401);

    // Key times are stored in whole seconds: wait past the revocation second.
    await sleep(2100);
    const fresh = await createKey(await signinToken(member.email));
    await withKey(fresh).expect(200);
  });

  it('refuses a key created before a password reset', async () => {
    const member = await inviteMember('m8c-key-reset');
    const key = await createKey(member.token);
    await withKey(key).expect(200);
    await sleep(1100);

    await http()
      .post('/auth/send_reset_password')
      .send({ email: member.email })
      .expect(201);
    const reset = await app
      .get<Knex>(SystemKnexConnection)('password_resets')
      .where({ email: member.email })
      .first();
    await http()
      .post(`/auth/reset_password/${reset.token}`)
      .send({ password: 'M8c-new-password-2' })
      .expect(201);

    await withKey(key).expect(401);
  });
});

describe('Two-step changes and API keys (e2e)', () => {
  const enableTotp = async (userId: number) => {
    const twoFactor = app.get(TwoFactorService);
    const { secret } = await twoFactor.startSetup(userId);
    await twoFactor.confirmSetup(userId, generateTotpCode(secret));
    return secret;
  };

  it('keeps a key when two-step is turned on, and revokes it when two-step is turned off', async () => {
    const member = await inviteMember('m8c-key-totp-off');
    const key = await createKey(member.token);
    const secret = await enableTotp(member.userId);
    await withKey(key).expect(200);

    await app.get(TwoFactorService).disable(member.userId, PASSWORD, {
      code: generateTotpCode(secret, Date.now() + 30 * 1000),
    });

    await withKey(key).expect(401);
  });

  it('revokes the keys of a member whose two-step an administrator resets', async () => {
    const member = await inviteMember('m8c-key-admin-reset');
    const key = await createKey(member.token);
    await enableTotp(member.userId);
    await withKey(key).expect(200);

    await asAdmin(http().post(`/ob/users/${member.userId}/two-factor/reset`))
      .send({ password: ADMIN_PASSWORD })
      .expect(200);

    await withKey(key).expect(401);
  });
});

describe('Only administrators manage API keys (e2e)', () => {
  it('refuses list, create and revoke to a member without manage all', async () => {
    const staff = await inviteMember('m8c-key-staff', STAFF_ROLE_ID);
    const asStaff = asUser(staff.token);

    await asStaff(http().get('/api-keys')).expect(403);
    await asStaff(http().post('/api-keys/generate'))
      .send({ name: 'staff key' })
      .expect(403);

    const adminKey = await asAdmin(http().post('/api-keys/generate'))
      .send({ name: 'admin key' })
      .expect(201);
    await asStaff(http().put(`/api-keys/${adminKey.body.id}/revoke`)).expect(
      403,
    );
    // The administrator's key is untouched.
    await withKey(String(adminKey.body.key)).expect(200);
  });

  it('lets an administrator list, create and revoke keys', async () => {
    const created = await asAdmin(http().post('/api-keys/generate'))
      .send({ name: 'admin key 2' })
      .expect(201);
    await asAdmin(http().get('/api-keys')).expect(200);
    await asAdmin(http().put(`/api-keys/${created.body.id}/revoke`)).expect(
      200,
    );
    await withKey(String(created.body.key)).expect(401);
  });
});

describe('An API key acts only on its own company (e2e)', () => {
  it('ignores an organization-id header of another company', async () => {
    // A second company: a fresh signup creates its own tenant.
    const email = uniqueEmail('m8c-key-other-company');
    await http()
      .post('/auth/signup')
      .send({
        firstName: 'Other',
        lastName: 'Company',
        email,
        password: PASSWORD,
      })
      .expect(201);
    const otherUser = await app
      .get<typeof SystemUser>(SystemUser.name)
      .query()
      .findOne({ email });
    const otherTenant = await TenantModel.query().findById(otherUser.tenantId);
    expect(otherTenant.organizationId).not.toEqual(admin.organizationId);

    const created = await asAdmin(http().post('/api-keys/generate'))
      .send({ name: 'own company key' })
      .expect(201);
    const key = String(created.body.key);

    const name = `M8c own company ${Date.now()}`;
    const account = await http()
      .post('/accounts')
      .set('Authorization', `Bearer ${key}`)
      .set('organization-id', otherTenant.organizationId)
      .send({ name, accountType: 'cash' })
      .expect(201);

    // The account landed in the key's own company.
    const own = await asAdmin(
      http().get(`/accounts/${account.body.id}`),
    ).expect(200);
    expect(own.body.name ?? own.body.data?.name).toEqual(name);
  });
});
