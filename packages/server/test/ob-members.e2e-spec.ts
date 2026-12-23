import request = require('supertest');
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { AppModule } from '../src/modules/App/App.module';
import { SystemUser } from '../src/modules/System/models/SystemUser';
import { TenantModel } from '../src/modules/System/models/TenantModel';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { TenantUser } from '../src/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { TwoFactorService } from '../src/modules/Auth/two-factor/TwoFactor.service';
import { UserWebAuthnCredential } from '../src/modules/Auth/two-factor/models/UserWebAuthnCredential.model';
import { generateTotpCode } from '../src/modules/Auth/two-factor/totp';
import { ObAuthEvent } from '../src/modules/ob/Security/models/ObAuthEvent.model';

/**
 * Evenbooks M8 P5a: member management is Admin-only, the owner and the last
 * admin are protected, built-in roles are read-only, a user changes their own
 * password, and every change writes a security event.
 * See docs/evenbooks/design/m8-p5-users-profile.md.
 */
let app: INestApplication;

const PASSWORD = 'P5a-test-password-1';
// The shared e2e user (see init-app-test.ts): the owner of a built company.
const OWNER_EMAIL = 'kk@kk.com';
const OWNER_PASSWORD = '1231231230';
const ADMIN_ROLE_ID = 1;
const STAFF_ROLE_ID = 2;

const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

const signin = (email: string, password = PASSWORD) =>
  http().post('/auth/signin').send({ email, password });

const tokenFor = async (email: string, password = PASSWORD) => {
  const res = await signin(email, password).expect(201);
  expect(res.body.access_token).toBeTruthy();
  return String(res.body.access_token);
};

let organizationId: string;
let tenantId: number;
let ownerToken: string;
let ownerUserId: number;

const as = (token: string) => (req: request.Test) =>
  req
    .set('Authorization', `Bearer ${token}`)
    .set('organization-id', organizationId);
const asOwner = (req: request.Test) => as(ownerToken)(req);

interface Member {
  email: string;
  systemUserId: number;
  tenantUserId: number;
  token: string;
}

const tenantUserIdOf = async (email: string): Promise<number> => {
  const res = await asOwner(http().get('/users')).expect(200);
  const row = res.body.find((u: any) => u.email === email);
  expect(row).toBeTruthy();
  return Number(row.id);
};

/** Invites a pending user (not accepted). */
const invitePending = async (prefix: string, roleId = STAFF_ROLE_ID) => {
  const email = uniqueEmail(prefix);
  await asOwner(http().patch('/invite')).send({ email, roleId }).expect(200);
  return { email, tenantUserId: await tenantUserIdOf(email) };
};

/** Invites a member into the owner's company and accepts the invite. */
const inviteMember = async (
  prefix: string,
  roleId = STAFF_ROLE_ID,
): Promise<Member> => {
  const { email, tenantUserId } = await invitePending(prefix, roleId);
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
  return {
    email,
    systemUserId: user.id,
    tenantUserId,
    token: await tokenFor(email),
  };
};

/** Runs `fn` inside the owner's company, outside HTTP. */
const inTenant = async <T>(fn: () => Promise<T>): Promise<T> => {
  const cls = app.get(ClsService);
  return cls.runWith({ organizationId } as any, async () => {
    await cls.resolveProxyProviders();
    return fn();
  });
};

const createRole = async (permissions: any[], name = uniqueEmail('role')) => {
  const res = await asOwner(http().post('/roles'))
    .send({
      roleName: name.slice(0, 40),
      roleDescription: 'P5a test role',
      permissions,
    })
    .expect(201);
  return Number(res.body.data.id);
};

const errorType = (res: request.Response) => res.body?.errors?.[0]?.type;

/** The latest event of this company with the given name and tenant user. */
const latestEvent = async (event: string, match?: Record<string, any>) => {
  const rows = await ObAuthEvent.query()
    .where({ event, tenantId })
    .orderBy('id', 'desc')
    .limit(50);
  return rows.find((row) => {
    if (!match) return true;
    const detail = row.detail ? JSON.parse(row.detail) : {};
    return Object.entries(match).every(([k, v]) => detail[k] === v);
  });
};

/** Only ids and role names: never an email, a password or a token. */
const ALLOWED_DETAIL_KEYS = [
  'tenant_user_id',
  'role',
  'from',
  'to',
  'role_id',
  'name',
];
const expectSecretFree = (
  row: ObAuthEvent | undefined,
  ...secrets: string[]
) => {
  expect(row).toBeTruthy();
  const text = row.detail ?? '';
  expect(text).not.toContain('@');
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
  const detail = text ? JSON.parse(text) : {};
  for (const key of Object.keys(detail)) {
    expect(ALLOWED_DETAIL_KEYS).toContain(key);
  }
};

beforeAll(async () => {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  app = moduleFixture.createNestApplication();
  await app.init();

  const res = await signin(OWNER_EMAIL, OWNER_PASSWORD).expect(201);
  ownerToken = String(res.body.access_token);
  organizationId = String(res.body.organization_id);
  ownerUserId = Number(res.body.user_id);
  tenantId = (await TenantModel.query().findOne({ organizationId })).id;
});

afterAll(async () => {
  await app.close();
});

describe('Member management is Admin-only (e2e)', () => {
  let staff: Member;
  let other: Member;
  let customRoleId: number;

  beforeAll(async () => {
    staff = await inviteMember('p5a-staff');
    other = await inviteMember('p5a-other');
    customRoleId = await createRole([
      { subject: 'Item', ability: 'View', value: true },
    ]);
  });

  it('refuses every user, invite and role mutation to a Staff member', async () => {
    const asStaff = as(staff.token);
    const refusals = [
      () =>
        asStaff(http().patch('/invite')).send({
          email: uniqueEmail('p5a-x'),
          roleId: ADMIN_ROLE_ID,
        }),
      () =>
        asStaff(http().post('/invite/bulk')).send({
          invites: [{ email: uniqueEmail('p5a-y'), roleId: ADMIN_ROLE_ID }],
        }),
      () => asStaff(http().post(`/invite/users/${other.tenantUserId}/resend`)),
      () =>
        asStaff(http().put(`/users/${other.tenantUserId}`)).send({
          firstName: 'X',
          lastName: 'Y',
          email: other.email,
          roleId: ADMIN_ROLE_ID,
        }),
      () => asStaff(http().delete(`/users/${other.tenantUserId}`)),
      () =>
        asStaff(http().post('/roles')).send({
          roleName: 'p5a-staff-role',
          roleDescription: 'x',
          permissions: [{ subject: 'Item', ability: 'View', value: true }],
        }),
      () =>
        asStaff(http().put(`/roles/${customRoleId}`)).send({
          roleName: 'renamed',
          roleDescription: 'x',
          permissions: [{ subject: 'Item', ability: 'View', value: true }],
        }),
      () => asStaff(http().delete(`/roles/${customRoleId}`)),
    ];
    // Built lazily: supertest binds the shared server when a request is made.
    for (const send of refusals) {
      const res = await send();
      expect(res.status).toBe(403);
      expect(errorType(res)).toBe('MEMBERS_ADMIN_REQUIRED');
    }
    // Nothing changed: the other member is still there with their role.
    const res = await asOwner(
      http().get(`/users/${other.tenantUserId}`),
    ).expect(200);
    expect(res.body.role_id).toBe(STAFF_ROLE_ID);
  });

  it('refuses role mutations to a custom role that holds Role abilities', async () => {
    const roleManagerRoleId = await createRole([
      { subject: 'Role', ability: 'View', value: true },
      { subject: 'Role', ability: 'Create', value: true },
      { subject: 'Role', ability: 'Edit', value: true },
      { subject: 'Role', ability: 'Delete', value: true },
    ]);
    const manager = await inviteMember('p5a-role-manager', roleManagerRoleId);
    const asManager = as(manager.token);

    // Viewing keeps the upstream Role:view check.
    await asManager(http().get('/roles')).expect(200);

    const body = {
      roleName: 'p5a-manager-role',
      roleDescription: 'x',
      permissions: [{ subject: 'Item', ability: 'View', value: true }],
    };
    for (const send of [
      () => asManager(http().post('/roles')).send(body),
      () => asManager(http().put(`/roles/${customRoleId}`)).send(body),
      () => asManager(http().delete(`/roles/${customRoleId}`)),
    ]) {
      const res = await send();
      expect(res.status).toBe(403);
      expect(errorType(res)).toBe('MEMBERS_ADMIN_REQUIRED');
    }
  });

  it('keeps the users list readable by every member, with is_owner on exactly one row', async () => {
    const res = await as(staff.token)(http().get('/users')).expect(200);
    const owners = res.body.filter((u: any) => u.is_owner === true);
    expect(owners).toHaveLength(1);
    expect(owners[0].email).toBe(OWNER_EMAIL);
    expect(res.body.every((u: any) => typeof u.is_owner === 'boolean')).toBe(
      true,
    );
    await as(staff.token)(http().get(`/users/${other.tenantUserId}`)).expect(
      200,
    );
  });

  it('lets any member save their own name, not their own email or role', async () => {
    const asStaff = as(staff.token);
    await asStaff(http().put(`/users/${staff.tenantUserId}`))
      .send({
        firstName: 'Renamed',
        lastName: 'Staff',
        email: staff.email,
        roleId: STAFF_ROLE_ID,
      })
      .expect(200);
    const after = await asOwner(
      http().get(`/users/${staff.tenantUserId}`),
    ).expect(200);
    expect(after.body.first_name).toBe('Renamed');

    const email = await asStaff(http().put(`/users/${staff.tenantUserId}`))
      .send({
        firstName: 'Renamed',
        lastName: 'Staff',
        email: uniqueEmail('p5a-new-email'),
        roleId: STAFF_ROLE_ID,
      })
      .expect(400);
    expect(errorType(email)).toBe('EMAIL_READ_ONLY');

    const role = await asStaff(http().put(`/users/${staff.tenantUserId}`))
      .send({
        firstName: 'Renamed',
        lastName: 'Staff',
        email: staff.email,
        roleId: ADMIN_ROLE_ID,
      })
      .expect(400);
    expect(errorType(role)).toBe('CANNOT_AUTHORIZED_USER_MUTATE_ROLE');
  });

  it("refuses to change an accepted user's email, even for the owner", async () => {
    const res = await asOwner(http().put(`/users/${other.tenantUserId}`))
      .send({
        firstName: 'Other',
        lastName: 'User',
        email: uniqueEmail('p5a-changed'),
        roleId: STAFF_ROLE_ID,
      })
      .expect(400);
    expect(errorType(res)).toBe('EMAIL_READ_ONLY');
  });
});

describe('Self, owner and last-admin protections (e2e)', () => {
  let admin: Member;
  let ownerTenantUserId: number;

  beforeAll(async () => {
    admin = await inviteMember('p5a-admin', ADMIN_ROLE_ID);
    ownerTenantUserId = await tenantUserIdOf(OWNER_EMAIL);
  });

  it('refuses deleting yourself', async () => {
    const asAdmin = as(admin.token);
    const self = await asAdmin(
      http().delete(`/users/${admin.tenantUserId}`),
    ).expect(400);
    expect(errorType(self)).toBe('CANNOT_DELETE_SELF');

    const owner = await asOwner(
      http().delete(`/users/${ownerTenantUserId}`),
    ).expect(400);
    expect(errorType(owner)).toBe('CANNOT_DELETE_SELF');
  });

  it('refuses a non-owner admin editing, demoting or deleting the owner', async () => {
    const asAdmin = as(admin.token);
    const rename = await asAdmin(http().put(`/users/${ownerTenantUserId}`))
      .send({
        firstName: 'Not',
        lastName: 'Allowed',
        email: OWNER_EMAIL,
        roleId: ADMIN_ROLE_ID,
      })
      .expect(403);
    expect(errorType(rename)).toBe('MEMBER_OUTRANKS_YOU');

    const demote = await asAdmin(http().put(`/users/${ownerTenantUserId}`))
      .send({
        firstName: 'Test',
        lastName: 'User',
        email: OWNER_EMAIL,
        roleId: STAFF_ROLE_ID,
      })
      .expect(403);
    expect(errorType(demote)).toBe('MEMBER_OUTRANKS_YOU');

    const remove = await asAdmin(
      http().delete(`/users/${ownerTenantUserId}`),
    ).expect(403);
    expect(errorType(remove)).toBe('MEMBER_OUTRANKS_YOU');

    // The owner is still an active Admin.
    const res = await asOwner(http().get(`/users/${ownerTenantUserId}`)).expect(
      200,
    );
    expect(res.body.role_id).toBe(ADMIN_ROLE_ID);
    expect(res.body.active).toBeTruthy();
  });

  it('refuses the owner changing their own role', async () => {
    const res = await asOwner(http().put(`/users/${ownerTenantUserId}`))
      .send({
        firstName: 'Test',
        lastName: 'User',
        email: OWNER_EMAIL,
        roleId: STAFF_ROLE_ID,
      })
      .expect(400);
    expect(errorType(res)).toBe('CANNOT_AUTHORIZED_USER_MUTATE_ROLE');
  });

  it('keeps activation owner-only, and the owner cannot be made inactive', async () => {
    const asAdmin = as(admin.token);
    await asAdmin(http().put(`/users/${ownerTenantUserId}/inactivate`)).expect(
      403,
    );
    await asOwner(http().put(`/users/${ownerTenantUserId}/inactivate`)).expect(
      400,
    );
  });

  it('lets an admin manage other members', async () => {
    const member = await inviteMember('p5a-managed');
    await as(admin.token)(http().put(`/users/${member.tenantUserId}`))
      .send({
        firstName: 'Managed',
        lastName: 'Member',
        email: member.email,
        roleId: ADMIN_ROLE_ID,
      })
      .expect(200);
    await as(admin.token)(
      http().delete(`/users/${member.tenantUserId}`),
    ).expect(200);
  });
});

describe('Owner and accepted-user emails stay unchanged (e2e)', () => {
  let staff: Member;
  let admin: Member;
  let ownerTenantUserId: number;

  beforeAll(async () => {
    staff = await inviteMember('p5a-email-staff');
    admin = await inviteMember('p5a-email-admin', ADMIN_ROLE_ID);
    ownerTenantUserId = await tenantUserIdOf(OWNER_EMAIL);
  });

  const ownerSystemEmail = async () =>
    (
      await app
        .get<typeof SystemUser>(SystemUser.name)
        .query()
        .findById(ownerUserId)
    ).email;

  it("refuses a Staff member editing the owner's email or role, or deleting the owner", async () => {
    const asStaff = as(staff.token);
    const email = await asStaff(http().put(`/users/${ownerTenantUserId}`))
      .send({
        firstName: 'Test',
        lastName: 'User',
        email: uniqueEmail('p5a-owner-email'),
        roleId: ADMIN_ROLE_ID,
      })
      .expect(403);
    expect(errorType(email)).toBe('MEMBERS_ADMIN_REQUIRED');

    const role = await asStaff(http().put(`/users/${ownerTenantUserId}`))
      .send({
        firstName: 'Test',
        lastName: 'User',
        email: OWNER_EMAIL,
        roleId: STAFF_ROLE_ID,
      })
      .expect(403);
    expect(errorType(role)).toBe('MEMBERS_ADMIN_REQUIRED');

    const remove = await asStaff(
      http().delete(`/users/${ownerTenantUserId}`),
    ).expect(403);
    expect(errorType(remove)).toBe('MEMBERS_ADMIN_REQUIRED');

    const invite = await asStaff(http().patch('/invite'))
      .send({ email: uniqueEmail('p5a-staff-invite'), roleId: ADMIN_ROLE_ID })
      .expect(403);
    expect(errorType(invite)).toBe('MEMBERS_ADMIN_REQUIRED');

    expect(await ownerSystemEmail()).toBe(OWNER_EMAIL);
  });

  it("refuses an admin changing the owner's or another accepted user's email", async () => {
    const asAdmin = as(admin.token);
    const owner = await asAdmin(http().put(`/users/${ownerTenantUserId}`))
      .send({
        firstName: 'Test',
        lastName: 'User',
        email: uniqueEmail('p5a-owner-email'),
        roleId: ADMIN_ROLE_ID,
      })
      .expect(403);
    expect(errorType(owner)).toBe('MEMBER_OUTRANKS_YOU');

    const member = await asAdmin(http().put(`/users/${staff.tenantUserId}`))
      .send({
        firstName: 'Member',
        lastName: 'User',
        email: uniqueEmail('p5a-member-email'),
        roleId: STAFF_ROLE_ID,
      })
      .expect(400);
    expect(errorType(member)).toBe('EMAIL_READ_ONLY');

    // The owner's own email is read-only too.
    const self = await asOwner(http().put(`/users/${ownerTenantUserId}`))
      .send({
        firstName: 'Test',
        lastName: 'User',
        email: uniqueEmail('p5a-owner-self'),
        roleId: ADMIN_ROLE_ID,
      })
      .expect(400);
    expect(errorType(self)).toBe('EMAIL_READ_ONLY');

    // The sign-in emails in the system database are unchanged.
    expect(await ownerSystemEmail()).toBe(OWNER_EMAIL);
    const staffUser = await app
      .get<typeof SystemUser>(SystemUser.name)
      .query()
      .findById(staff.systemUserId);
    expect(staffUser.email).toBe(staff.email);
  });
});

describe('Invites from a second company (e2e)', () => {
  // A user who owns two companies invites from the second one: the invite
  // must belong to that company, not to the user's first one.
  it('records the invite under the company it was sent from', async () => {
    const email = uniqueEmail('p5a-two-co-owner');
    await http()
      .post('/auth/signup')
      .send({ firstName: 'Two', lastName: 'Co', email, password: PASSWORD })
      .expect(201);
    const first = await signin(email).expect(201);
    const token = String(first.body.access_token);
    const firstOrg = String(first.body.organization_id);
    const asIn = (org: string) => (req: request.Test) =>
      req.set('Authorization', `Bearer ${token}`).set('organization-id', org);

    const waitForCompany = async (org: string) => {
      for (let i = 0; i < 120; i++) {
        const res = await asIn(org)(http().get('/users'));
        if (res.status === 200) return;
        await sleep(2000);
      }
      throw new Error(`company ${org} was not built in time`);
    };
    const company = {
      baseCurrency: 'USD',
      location: 'US',
      language: 'en',
      fiscalYear: 'january',
      timezone: 'America/New_York',
    };
    const build = await asIn(firstOrg)(http().post('/organization/build')).send(
      { name: 'P5a first company', ...company },
    );
    expect([200, 201]).toContain(build.status);
    await waitForCompany(firstOrg);

    const created = await asIn(firstOrg)(http().post('/workspaces'))
      .send({ name: 'P5a second company', ...company })
      .expect(200);
    const secondOrg = String(
      created.body.organization_id ?? created.body.organizationId,
    );
    expect(secondOrg).not.toBe(firstOrg);
    await waitForCompany(secondOrg);
    const secondTenantId = Number(
      (await TenantModel.query().findOne({ organizationId: secondOrg })).id,
    );

    const invitee = uniqueEmail('p5a-two-co-invitee');
    await asIn(secondOrg)(http().patch('/invite'))
      .send({ email: invitee, roleId: STAFF_ROLE_ID })
      .expect(200);
    const knex = app.get<Knex>(SystemKnexConnection);
    const invite = await knex('user_invites').where({ email: invitee }).first();
    expect(Number(invite.tenantId ?? invite.tenant_id)).toBe(secondTenantId);
    const invitedSystemUser = await app
      .get<typeof SystemUser>(SystemUser.name)
      .query()
      .findOne({ email: invitee });
    expect(Number(invitedSystemUser.tenantId)).toBe(secondTenantId);

    await http()
      .post(`/invite/accept/${invite.token}`)
      .send({ firstName: 'Invited', lastName: 'User', password: PASSWORD })
      .expect(201);
    const memberships = await knex('user_tenants').where({
      user_id: invitedSystemUser.id,
    });
    expect(
      memberships.map((m: any) => Number(m.tenantId ?? m.tenant_id)),
    ).toEqual([secondTenantId]);
    const users = await asIn(secondOrg)(http().get('/users')).expect(200);
    const row = users.body.find((u: any) => u.email === invitee);
    expect(row?.invite_accepted_at).toBeTruthy();
  }, 600_000);
});

describe('Last active Admin (e2e, review fix C)', () => {
  // The owner is always an active Admin, so in a consistent company the rule
  // can't trigger. Here nobody else counts as one, until restored: the Admins
  // earlier tests invited are made inactive. The owner, who has to stay active
  // to send the requests, loses the accept date instead.
  const setActive = async (ids: number[], active: boolean) =>
    inTenant(async () => {
      const users = app.get(TenantUser.name, { strict: false });
      await users().query().whereIn('id', ids).patch({ active });
    });
  const setAccepted = async (id: number, inviteAcceptedAt: any) =>
    inTenant(async () => {
      const users = app.get(TenantUser.name, { strict: false });
      const { inviteAcceptedAt: before } = await users().query().findById(id);
      await users().query().findById(id).patch({ inviteAcceptedAt });
      return before;
    });
  const otherActiveAdminIds = async (exceptId: number) =>
    inTenant(async () => {
      const users = app.get(TenantUser.name, { strict: false });
      const rows = await users()
        .query()
        .joinRelated('role')
        .where('role.slug', 'admin')
        .where('users.active', true)
        .whereNot('users.id', exceptId)
        .select('users.id');
      return rows.map((r: any) => Number(r.id));
    });

  it('refuses demoting, deactivating or deleting the last active Admin', async () => {
    const admin = await inviteMember('p5a-last-admin', ADMIN_ROLE_ID);
    const ownerId = await tenantUserIdOf(OWNER_EMAIL);
    const active = await otherActiveAdminIds(admin.tenantUserId);
    expect(active).toContain(ownerId);
    const others = active.filter((id) => id !== ownerId);
    await setActive(others, false);
    const acceptedAt = await setAccepted(ownerId, null);
    try {
      const demote = await asOwner(http().put(`/users/${admin.tenantUserId}`))
        .send({
          firstName: 'Last',
          lastName: 'Admin',
          email: admin.email,
          roleId: STAFF_ROLE_ID,
        })
        .expect(400);
      expect(errorType(demote)).toBe('LAST_ADMIN_REQUIRED');

      const deactivate = await asOwner(
        http().put(`/users/${admin.tenantUserId}/inactivate`),
      ).expect(400);
      expect(errorType(deactivate)).toBe('LAST_ADMIN_REQUIRED');

      const remove = await asOwner(
        http().delete(`/users/${admin.tenantUserId}`),
      ).expect(400);
      expect(errorType(remove)).toBe('LAST_ADMIN_REQUIRED');

      // A name change keeps the role, so it is not a demotion.
      await asOwner(http().put(`/users/${admin.tenantUserId}`))
        .send({
          firstName: 'Renamed',
          lastName: 'Admin',
          email: admin.email,
          roleId: ADMIN_ROLE_ID,
        })
        .expect(200);
    } finally {
      await setAccepted(ownerId, acceptedAt);
      await setActive(others, true);
    }
    // With the owner counted again, another active Admin remains.
    await asOwner(http().delete(`/users/${admin.tenantUserId}`)).expect(200);
  });
});

describe('Malformed and missing ids (e2e, review fix A)', () => {
  let staff: Member;

  beforeAll(async () => {
    staff = await inviteMember('p5a-ids');
  });

  it("refuses '5abc' instead of skipping the target checks", async () => {
    const edit = await asOwner(http().put('/users/5abc'))
      .send({
        firstName: 'X',
        lastName: 'Y',
        email: 'x@example.com',
        roleId: STAFF_ROLE_ID,
      })
      .expect(400);
    expect(errorType(edit)).toBe('MEMBERS_ID_INVALID');

    const del = await asOwner(http().delete('/users/5abc')).expect(400);
    expect(errorType(del)).toBe('MEMBERS_ID_INVALID');

    // Even for a Staff member the id is refused before anything else.
    const staffDel = await as(staff.token)(
      http().delete(`/users/${staff.tenantUserId}abc`),
    ).expect(400);
    expect(errorType(staffDel)).toBe('MEMBERS_ID_INVALID');

    const role = await asOwner(http().put('/roles/5abc'))
      .send({
        roleName: 'p5a-bad-id',
        roleDescription: 'x',
        permissions: [{ subject: 'Item', ability: 'View', value: true }],
      })
      .expect(400);
    expect(errorType(role)).toBe('MEMBERS_ID_INVALID');

    // Routes without a target rule rely on ParseIntPipe.
    await asOwner(http().post('/invite/users/5abc/resend')).expect(400);
    await asOwner(http().get('/users/5abc')).expect(400);
  });

  it('refuses a missing user or role with 404 for an admin, 403 for Staff', async () => {
    const missing = 99999999;
    const edit = await asOwner(http().put(`/users/${missing}`))
      .send({
        firstName: 'X',
        lastName: 'Y',
        email: 'x@example.com',
        roleId: STAFF_ROLE_ID,
      })
      .expect(404);
    expect(errorType(edit)).toBe('USER_NOT_FOUND');

    const del = await asOwner(http().delete(`/users/${missing}`)).expect(404);
    expect(errorType(del)).toBe('USER_NOT_FOUND');

    const inactivate = await asOwner(
      http().put(`/users/${missing}/inactivate`),
    ).expect(404);
    expect(errorType(inactivate)).toBe('USER_NOT_FOUND');

    const role = await asOwner(http().put(`/roles/${missing}`))
      .send({
        roleName: 'p5a-missing',
        roleDescription: 'x',
        permissions: [{ subject: 'Item', ability: 'View', value: true }],
      })
      .expect(404);
    expect(errorType(role)).toBe('ROLE_NOT_FOUND');

    const staffDel = await as(staff.token)(
      http().delete(`/users/${missing}`),
    ).expect(403);
    expect(errorType(staffDel)).toBe('MEMBERS_ADMIN_REQUIRED');
  });
});

describe('Built-in roles are read-only (e2e)', () => {
  it('refuses editing or deleting the predefined Admin and Staff roles', async () => {
    for (const roleId of [ADMIN_ROLE_ID, STAFF_ROLE_ID]) {
      const edit = await asOwner(http().put(`/roles/${roleId}`))
        .send({
          roleName: 'Renamed',
          roleDescription: 'x',
          permissions: [{ subject: 'Item', ability: 'View', value: true }],
        })
        .expect(400);
      expect(errorType(edit)).toBe('ROLE_PREFINED');

      const remove = await asOwner(http().delete(`/roles/${roleId}`)).expect(
        400,
      );
      expect(errorType(remove)).toBe('ROLE_PREFINED');
    }
    const roles = await asOwner(http().get('/roles')).expect(200);
    const admin = roles.body.find((r: any) => r.id === ADMIN_ROLE_ID);
    expect(admin.slug).toBe('admin');
    expect(admin.name).not.toBe('Renamed');
  });

  it('still lets an admin edit a custom role', async () => {
    const roleId = await createRole([
      { subject: 'Item', ability: 'View', value: true },
    ]);
    await asOwner(http().put(`/roles/${roleId}`))
      .send({
        roleName: 'p5a-edited',
        roleDescription: 'x',
        permissions: [{ subject: 'Item', ability: 'Create', value: true }],
      })
      .expect(200);
  });
});

describe('Security events for member and role changes (e2e)', () => {
  it('records invites, resends and cancellations with actor and company, and no email', async () => {
    const pending = await invitePending('p5a-ev-invite');
    const invited = await latestEvent('user_invited', {
      tenant_user_id: pending.tenantUserId,
    });
    expectSecretFree(invited, pending.email);
    expect(invited.actorUserId).toBe(ownerUserId);
    expect(invited.tenantId).toBe(tenantId);
    expect(JSON.parse(invited.detail).role).toBe('staff');

    // A resend within 5 minutes is refused, so the invite is backdated.
    await inTenant(async () => {
      const users = app.get(TenantUser.name, { strict: false });
      await users()
        .query()
        .findById(pending.tenantUserId)
        .patch({ invitedAt: new Date(Date.now() - 10 * 60 * 1000) });
    });
    await asOwner(
      http().post(`/invite/users/${pending.tenantUserId}/resend`),
    ).expect(201);
    const resent = await latestEvent('user_invite_resent', {
      tenant_user_id: pending.tenantUserId,
    });
    expectSecretFree(resent, pending.email);
    expect(resent.actorUserId).toBe(ownerUserId);
    expect(resent.tenantId).toBe(tenantId);

    await asOwner(http().delete(`/users/${pending.tenantUserId}`)).expect(200);
    const cancelled = await latestEvent('user_invite_cancelled', {
      tenant_user_id: pending.tenantUserId,
    });
    expectSecretFree(cancelled, pending.email);
    expect(cancelled.actorUserId).toBe(ownerUserId);
    expect(cancelled.tenantId).toBe(tenantId);
  });

  it('records role changes, deactivation, activation and deletion of a member', async () => {
    const member = await inviteMember('p5a-ev-member');
    const target = { tenant_user_id: member.tenantUserId };

    await asOwner(http().put(`/users/${member.tenantUserId}`))
      .send({
        firstName: 'Member',
        lastName: 'User',
        email: member.email,
        roleId: ADMIN_ROLE_ID,
      })
      .expect(200);
    const changed = await latestEvent('user_role_changed', target);
    expectSecretFree(changed, member.email);
    expect(JSON.parse(changed.detail)).toMatchObject({
      from: 'staff',
      to: 'admin',
    });
    expect(changed.userId).toBe(member.systemUserId);
    expect(changed.actorUserId).toBe(ownerUserId);
    expect(changed.tenantId).toBe(tenantId);

    await asOwner(
      http().put(`/users/${member.tenantUserId}/inactivate`),
    ).expect(200);
    const deactivated = await latestEvent('user_deactivated', target);
    expectSecretFree(deactivated, member.email);
    expect(deactivated.userId).toBe(member.systemUserId);
    expect(deactivated.tenantId).toBe(tenantId);

    await asOwner(http().put(`/users/${member.tenantUserId}/activate`)).expect(
      200,
    );
    const activated = await latestEvent('user_activated', target);
    expectSecretFree(activated, member.email);
    expect(activated.actorUserId).toBe(ownerUserId);

    await asOwner(http().delete(`/users/${member.tenantUserId}`)).expect(200);
    const deleted = await latestEvent('user_deleted', target);
    expectSecretFree(deleted, member.email);
    expect(JSON.parse(deleted.detail).role).toBe('admin');
    expect(deleted.userId).toBe(member.systemUserId);
    expect(deleted.actorUserId).toBe(ownerUserId);
    expect(deleted.tenantId).toBe(tenantId);
  });

  it('does not record a role change when only the name changes', async () => {
    const member = await inviteMember('p5a-ev-rename');
    await asOwner(http().put(`/users/${member.tenantUserId}`))
      .send({
        firstName: 'Only',
        lastName: 'Name',
        email: member.email,
        roleId: STAFF_ROLE_ID,
      })
      .expect(200);
    expect(
      await latestEvent('user_role_changed', {
        tenant_user_id: member.tenantUserId,
      }),
    ).toBeUndefined();
  });

  it('records role creation, edit and deletion', async () => {
    const name = `p5a-ev-role-${Date.now()}`;
    const roleId = await createRole(
      [{ subject: 'Item', ability: 'View', value: true }],
      name,
    );
    const created = await latestEvent('role_created', { role_id: roleId });
    expectSecretFree(created);
    expect(JSON.parse(created.detail).name).toBe(name);
    expect(created.userId).toBeNull();
    expect(created.actorUserId).toBe(ownerUserId);
    expect(created.tenantId).toBe(tenantId);

    await asOwner(http().put(`/roles/${roleId}`))
      .send({
        roleName: `${name}-x`,
        roleDescription: 'x',
        permissions: [{ subject: 'Item', ability: 'View', value: true }],
      })
      .expect(200);
    const edited = await latestEvent('role_edited', { role_id: roleId });
    expectSecretFree(edited);
    expect(edited.tenantId).toBe(tenantId);

    await asOwner(http().delete(`/roles/${roleId}`)).expect(200);
    const deleted = await latestEvent('role_deleted', { role_id: roleId });
    expectSecretFree(deleted);
    expect(deleted.actorUserId).toBe(ownerUserId);
    expect(deleted.tenantId).toBe(tenantId);
  });

  it("shows the events in this company's security list only", async () => {
    const pending = await invitePending('p5a-ev-list');
    const res = await asOwner(
      http().get('/ob/security/events').query({ page_size: 100 }),
    ).expect(200);
    const listed = res.body.events.find(
      (row: any) =>
        row.event === 'user_invited' &&
        row.detail?.tenant_user_id === pending.tenantUserId,
    );
    expect(listed).toBeTruthy();
    expect(listed.tenant_id).toBe(tenantId);
    expect(listed.actor_user_id).toBe(ownerUserId);
  });
});

describe('Change your own password (e2e)', () => {
  const changePassword = (token: string, body: Record<string, any>) =>
    http()
      .post('/ob/auth/password')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  it('refuses a wrong current password, a short one, and the same password', async () => {
    const member = await inviteMember('p5a-pw-refused');

    const wrong = await changePassword(member.token, {
      current_password: 'not-the-password',
      new_password: 'Another-password-2',
    }).expect(400);
    expect(errorType(wrong)).toBe('CURRENT_PASSWORD_INVALID');

    await changePassword(member.token, {
      current_password: PASSWORD,
      new_password: 'short',
    }).expect(400);

    const same = await changePassword(member.token, {
      current_password: PASSWORD,
      new_password: PASSWORD,
    }).expect(400);
    expect(errorType(same)).toBe('PASSWORD_UNCHANGED');

    // The session survives the refusals.
    await as(member.token)(http().get('/users')).expect(200);
  });

  it('ends the old session and returns a working token when two-step is off', async () => {
    const member = await inviteMember('p5a-pw-plain');

    await sleep(5);
    const res = await changePassword(member.token, {
      current_password: PASSWORD,
      new_password: 'P5a-new-password-2',
    }).expect(200);
    expect(res.body.changed).toBe(true);
    expect(res.body.sign_in_required).toBe(false);
    expect(res.body.token).toBeTruthy();

    await as(member.token)(http().get('/users')).expect(401);
    await as(String(res.body.token))(http().get('/users')).expect(200);
  });

  it('asks for sign-in again when a security key is registered', async () => {
    const member = await inviteMember('p5a-pw-key');
    await app
      .get<typeof UserWebAuthnCredential>(UserWebAuthnCredential.name)
      .query()
      .insert({
        userId: member.systemUserId,
        name: 'Test key',
        credentialId: uniqueEmail('credential'),
        publicKey: 'test-public-key',
        counter: 0,
        backedUp: false,
      });

    await sleep(5);
    const res = await changePassword(member.token, {
      current_password: PASSWORD,
      new_password: 'P5a-new-password-2',
    }).expect(200);
    expect(res.body).toEqual({ changed: true, sign_in_required: true });
    await as(member.token)(http().get('/users')).expect(401);
  });

  it('with two-step on: ends old sessions and pending challenges, keeps API keys, and asks for sign-in again', async () => {
    const member = await inviteMember('p5a-pw-change', ADMIN_ROLE_ID);
    const newPassword = 'P5a-new-password-2';

    // An API key the member created keeps working after the change. Only
    // administrators create keys (M8c).
    const keyRes = await as(member.token)(http().post('/api-keys/generate'))
      .send({ name: 'p5a-integration' })
      .expect(201);
    const apiKey = String(keyRes.body.key);
    expect(apiKey).toBeTruthy();

    // Two-step on, a session from a finished challenge, and a second
    // challenge left pending.
    const twoFactor = app.get(TwoFactorService);
    const { secret } = await twoFactor.startSetup(member.systemUserId);
    const recoveryCodes = await twoFactor.confirmSetup(
      member.systemUserId,
      generateTotpCode(secret),
    );
    const first = await signin(member.email).expect(201);
    expect(first.body.two_factor_required).toBe(true);
    const finished = await http()
      .post('/auth/signin/2fa')
      .send({
        challenge_token: first.body.challenge_token,
        code: generateTotpCode(secret, Date.now() + 30 * 1000),
      })
      .expect(201);
    const oldToken = String(finished.body.access_token);
    const pending = await signin(member.email).expect(201);
    const pendingChallenge = String(pending.body.challenge_token);

    await sleep(5);
    const res = await changePassword(oldToken, {
      current_password: PASSWORD,
      new_password: newPassword,
    }).expect(200);
    expect(res.body).toEqual({ changed: true, sign_in_required: true });

    // The old session is dead.
    await as(oldToken)(http().get('/users')).expect(401);

    // The challenge started before the change cannot be finished.
    await http()
      .post('/auth/signin/2fa')
      .send({
        challenge_token: pendingChallenge,
        code: generateTotpCode(secret, Date.now() + 60 * 1000),
      })
      .expect(401);

    // The API key still works.
    await http()
      .get('/users')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('organization-id', organizationId)
      .expect(200);

    // The old password fails; the new one starts a sign-in.
    await signin(member.email).expect(401);
    const fresh = await signin(member.email, newPassword).expect(201);
    expect(fresh.body.two_factor_required).toBe(true);
    expect(fresh.body.access_token).toBeFalsy();
    const signedIn = await http()
      .post('/auth/signin/2fa')
      .send({
        challenge_token: fresh.body.challenge_token,
        recovery_code: recoveryCodes[0],
      })
      .expect(201);
    await as(String(signedIn.body.access_token))(http().get('/users')).expect(
      200,
    );

    const event = await ObAuthEvent.query()
      .where({ event: 'password_changed', userId: member.systemUserId })
      .first();
    expect(event).toBeTruthy();
    expect(event.actorUserId).toBe(member.systemUserId);
    expect(event.tenantId).toBe(tenantId);
    expect(event.detail ?? '').not.toContain(newPassword);
    expect(event.detail ?? '').not.toContain(PASSWORD);
  });

  it('refuses an API key', async () => {
    const member = await inviteMember('p5a-pw-apikey', ADMIN_ROLE_ID);
    const keyRes = await as(member.token)(http().post('/api-keys/generate'))
      .send({ name: 'p5a-key' })
      .expect(201);
    await http()
      .post('/ob/auth/password')
      .set('Authorization', `Bearer ${keyRes.body.key}`)
      .set('organization-id', organizationId)
      .send({ current_password: PASSWORD, new_password: 'Whatever-pass-3' })
      .expect(403);
  });
});
