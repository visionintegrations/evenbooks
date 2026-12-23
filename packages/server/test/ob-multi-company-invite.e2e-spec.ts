import request = require('supertest');
import { faker } from '@faker-js/faker';
import { createHash, randomBytes } from 'crypto';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { allow } from './_utils/restricted-user';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { CreditNote } from '../src/modules/CreditNotes/models/CreditNote';
import { VendorCredit } from '../src/modules/VendorCredit/models/VendorCredit';
import { TenantUser } from '../src/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { InviteAccountsService } from '../src/modules/ob/PendingInvites/InviteAccounts.service';
import { SyncTenantAcceptInviteSubscriber } from '../src/modules/UsersModule/subscribers/SyncTenantAcceptInvite.subscriber';

/**
 * Evenbooks: an email has one account, whichever companies invite it. Its
 * owner joins another company by signing in, never through the link alone, and
 * the inviting company isn't told that the account exists.
 *
 * Two real companies, both owned by the shared e2e user: the first is the
 * shared one, the second is added here.
 */
const PASSWORD = 'Multi-company-pass-1';
const OTHER_PASSWORD = 'Somebody-elses-pass-2';
const HOUR = 60 * 60 * 1000;
const UNKNOWN_TOKEN = 'f'.repeat(64);

const http = () => request(app.getHttpServer());
const knex = () => app.get<Knex>(SystemKnexConnection);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const newEmail = () =>
  `multi-${faker.string.alphanumeric(12).toLowerCase()}@example.com`;
const errorType = (res: request.Response) => res.body?.errors?.[0]?.type;

type Permission = 'items' | 'accounts';
interface Company {
  organizationId: string;
  tenantId: number;
  /** A role that reads items only, and one that reads accounts only. */
  roles: Record<Permission, number>;
}
let first: Company;
let second: Company;

const asOwner = (company: Pick<Company, 'organizationId'>, req: request.Test) =>
  req
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', company.organizationId);

const signin = async (email: string, password = PASSWORD) => {
  const res = await http()
    .post('/auth/signin')
    .send({ email, password })
    .expect(201);
  return String(res.body.access_token);
};
const as = (token: string, company: Company, req: request.Test) =>
  req
    .set('Authorization', `Bearer ${token}`)
    .set('organization-id', company.organizationId);

const usersOf = (email: string) => knex()('users').where({ email });
const membershipsOf = async (userId: number): Promise<number[]> => {
  const rows = await knex()('user_tenants').where({ userId });
  return rows
    .map((row: any) => Number(row.tenantId))
    .sort((a: number, b: number) => a - b);
};
const invitesOf = (company: Company, email: string) =>
  knex()('user_invites').where({ tenantId: company.tenantId, email });

/** Invites the email; returns the response, tenant user id and mailed token. */
const invite = async (
  company: Company,
  email: string,
  role: Permission = 'items',
) => {
  const res = await asOwner(company, http().patch('/invite'))
    .send({ email, roleId: company.roles[role] })
    .expect(200);
  const invites = await invitesOf(company, email);
  expect(invites).toHaveLength(1);
  return {
    body: res.body,
    id: Number(res.body.invited_user.id),
    token: String(invites[0].token),
  };
};
const accept = (token: string, password = PASSWORD) =>
  http()
    .post(`/invite/accept/${token}`)
    .send({ firstName: 'New', lastName: 'Person', password });
const join = (token: string, session?: string) => {
  const req = http().post(`/invite/join/${token}`);
  return session ? req.set('Authorization', `Bearer ${session}`) : req;
};
const claim = (token: string, password = OTHER_PASSWORD) =>
  http().post(`/invite/claim/${token}`).send({ password });
const listed = async (company: Company, id: number) => {
  const res = await asOwner(company, http().get('/users')).expect(200);
  return res.body.find((row: any) => Number(row.id) === id);
};
const remove = (company: Company, id: number) =>
  asOwner(company, http().delete(`/users/${id}`)).expect(200);

/** Somebody with an account, who belongs to the first company. */
const member = async (role: Permission = 'items') => {
  const email = newEmail();
  const { token, id } = await invite(first, email, role);
  await accept(token).expect(201);
  const [user] = await usersOf(email);
  return {
    email,
    tenantUserId: id,
    userId: Number(user.id),
    session: await signin(email),
  };
};

const setActive = (company: Company, id: number, active: boolean) =>
  asOwner(
    company,
    http().put(`/users/${id}/${active ? 'activate' : 'inactivate'}`),
  ).expect(200);

/** What the person may read in the company shows which role they have. */
const expectRole = async (
  session: string,
  company: Company,
  role: Permission,
) => {
  const items = await as(session, company, http().get('/items'));
  const accounts = await as(session, company, http().get('/accounts'));
  expect({ items: items.status, accounts: accounts.status }).toEqual(
    role === 'items'
      ? { items: 200, accounts: 403 }
      : { items: 403, accounts: 200 },
  );
};
const expectNoAccess = async (session: string, company: Company) => {
  await as(session, company, http().get('/items')).expect(401);
  await as(session, company, http().get('/accounts')).expect(401);
};

const createRole = async (
  organizationId: string,
  permissions: ReturnType<typeof allow>,
) => {
  const res = await asOwner({ organizationId }, http().post('/roles')).send({
    roleName: `Multi ${faker.string.alphanumeric(8)}`,
    roleDescription: 'e2e: multi-company invite',
    permissions,
  });
  expect(res.status).toBe(201);
  return Number(res.body.data?.id ?? res.body.id);
};
const company = async (organizationId: string): Promise<Company> => ({
  organizationId,
  tenantId: Number(
    (await knex()('tenants').where({ organizationId }).first()).id,
  ),
  roles: {
    items: await createRole(organizationId, allow('Item', ['View'])),
    accounts: await createRole(organizationId, allow('Account', ['View'])),
  },
});

/** Adds a company for the shared e2e user and waits until it is built. */
const addCompany = async (): Promise<string> => {
  const limit = process.env.EVENBOOKS_MAX_COMPANIES_PER_USER;
  process.env.EVENBOOKS_MAX_COMPANIES_PER_USER = '0';
  let res: request.Response;
  try {
    res = await http()
      .post('/workspaces')
      .set('Authorization', AuthorizationHeader)
      .send({
        name: 'Second Inviting Company',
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

  for (let i = 0; i < 300; i++) {
    const job = await http()
      .get(`/workspaces/build/${res.body.job_id}`)
      .set('Authorization', AuthorizationHeader)
      .expect(200);
    if (job.body.is_failed)
      throw new Error(`build failed: ${JSON.stringify(job.body)}`);
    if (job.body.is_completed) return String(res.body.organization_id);
    await sleep(1000);
  }
  throw new Error('The second company was not built in time.');
};

beforeAll(async () => {
  first = await company(orgainzationId);
  second = await company(await addCompany());
}, 600_000);

describe('Inviting somebody who has an account (e2e)', () => {
  it('creates no second account and leaves the existing one as it was', async () => {
    const person = await member();
    const before = await usersOf(person.email);
    const { token } = await invite(second, person.email);

    expect(await usersOf(person.email)).toEqual(before);
    expect(before).toHaveLength(1);
    expect(await membershipsOf(person.userId)).toEqual([first.tenantId]);
    // Only the reader of the mailed link is told to sign in.
    const check = await http().get(`/invite/check/${token}`).expect(200);
    expect(check.body.requires_signin).toBe(true);
  });

  it('tells the inviting company nothing about the account', async () => {
    const person = await member();
    const known = await invite(second, person.email);
    const unknown = await invite(second, newEmail());

    /** The parts that differ between any two invitations. */
    const comparable = (user: any) => {
      expect(user).toBeTruthy();
      const { id: _id, email, ...rest } = user;
      Object.keys(rest)
        .filter((key) => /_at(_|$)|_at$/.test(key) && rest[key])
        .forEach((key) => (rest[key] = 'a date'));
      return JSON.parse(
        JSON.stringify(rest).split(email).join('the email') || '{}',
      );
    };
    const views = async ({ id, body }: typeof known) => ({
      response: { ...body, invited_user: comparable(body.invited_user) },
      list: comparable(await listed(second, id)),
      one: comparable(
        (await asOwner(second, http().get(`/users/${id}`)).expect(200)).body,
      ),
    });
    const seen = await views(known);
    expect(seen).toEqual(await views(unknown));
    expect(seen.list.system_user_id ?? null).toBeNull();
    expect(seen.one.system_user_id ?? null).toBeNull();
    expect(seen.response.invited_user.system_user_id ?? null).toBeNull();

    // Resending says no more than inviting did.
    const cls = app.get(ClsService);
    await cls.runWith(
      { organizationId: second.organizationId } as any,
      async () => {
        await cls.resolveProxyProviders();
        const users = app.get(TenantUser.name, { strict: false });
        await users()
          .query()
          .whereIn('id', [known.id, unknown.id])
          .patch({ invitedAt: new Date(Date.now() - HOUR) });
      },
    );
    const resend = async (id: number) => {
      const res = await asOwner(
        second,
        http().post(`/invite/users/${id}/resend`),
      );
      return {
        status: res.status,
        message: res.body.message,
        user: comparable(res.body.user),
      };
    };
    const resent = await resend(known.id);
    expect([200, 201]).toContain(resent.status);
    expect(resent).toEqual(await resend(unknown.id));
    expect(resent.user.system_user_id ?? null).toBeNull();
    // The link was replaced, and still leads to the one account.
    const [current] = await invitesOf(second, person.email);
    expect(current.token).not.toBe(known.token);
    expect(Number(current.userId)).toBe(person.userId);
  });

  it('refuses the public accept and leaves the password alone', async () => {
    const person = await member();
    const { token } = await invite(second, person.email);
    const before = await usersOf(person.email);

    const res = await accept(token, OTHER_PASSWORD);
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('INVITE_SIGNIN_REQUIRED');

    expect(await usersOf(person.email)).toEqual(before);
    expect(await membershipsOf(person.userId)).toEqual([first.tenantId]);
    await signin(person.email);
    await http()
      .post('/auth/signin')
      .send({ email: person.email, password: OTHER_PASSWORD })
      .expect(401);
    // The invitation is still there for its owner.
    await join(token, person.session).expect(200);
  });
});

describe('Joining as the signed-in user (e2e)', () => {
  it('gives access only once joined, with the right role in each company', async () => {
    const person = await member('items');
    const { token, id } = await invite(second, person.email, 'accounts');
    await expectRole(person.session, first, 'items');
    await expectNoAccess(person.session, second);

    const res = await join(token, person.session).expect(200);
    expect(res.body).toEqual({ organization_id: second.organizationId });
    expect(await membershipsOf(person.userId)).toEqual(
      [first.tenantId, second.tenantId].sort((a, b) => a - b),
    );
    expect(await usersOf(person.email)).toHaveLength(1);
    expect(await invitesOf(second, person.email)).toHaveLength(0);
    expect(await listed(second, id)).toMatchObject({
      is_invite_accepted: true,
      system_user_id: person.userId,
    });

    // The same session, back and forth, then a new one.
    await expectRole(person.session, second, 'accounts');
    await expectRole(person.session, first, 'items');
    await expectRole(person.session, second, 'accounts');
    const later = await signin(person.email);
    await expectRole(later, first, 'items');
    await expectRole(later, second, 'accounts');

    // The link works once.
    const again = await join(token, person.session);
    expect(again.status).toBe(400);
    expect(errorType(again)).toBe('INVITE_TOKEN_INVALID');
  });

  it('refuses somebody else, a signed-out reader and an API key', async () => {
    const person = await member();
    const other = await member();
    const { token } = await invite(second, person.email);

    const refused = await join(token, other.session);
    expect(refused.status).toBe(403);
    expect(errorType(refused)).toBe('INVITE_OTHER_ACCOUNT');
    await join(token).expect(401);
    const key = await asOwner(first, http().post('/api-keys/generate'))
      .send({ name: 'Multi-company invite key' })
      .expect(201);
    await join(token, String(key.body.key)).expect(403);

    await expectNoAccess(other.session, second);
    await expectNoAccess(person.session, second);
    expect(await membershipsOf(other.userId)).toEqual([first.tenantId]);
    expect(await membershipsOf(person.userId)).toEqual([first.tenantId]);
    // None of that used the invitation up.
    await join(token, person.session).expect(200);
  });

  it('refuses a new person nobody has made an account for yet', async () => {
    const other = await member();
    const { token } = await invite(second, newEmail());
    const res = await join(token, other.session);
    expect(res.status).toBe(403);
    expect(errorType(res)).toBe('INVITE_OTHER_ACCOUNT');
    await accept(token).expect(201);
  });

  it('refuses an expired invitation', async () => {
    const person = await member();
    const { token } = await invite(second, person.email);
    await invitesOf(second, person.email).update({
      createdAt: new Date(Date.now() - 25 * HOUR),
    });
    const res = await join(token, person.session);
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('INVITE_TOKEN_INVALID');
    await expectNoAccess(person.session, second);
  });

  it('refuses a cancelled invitation, which leaves the account alone', async () => {
    const person = await member();
    const { token, id } = await invite(second, person.email);
    const before = await usersOf(person.email);
    await remove(second, id);

    const res = await join(token, person.session);
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('INVITE_TOKEN_INVALID');
    expect(errorType(await join(UNKNOWN_TOKEN, person.session))).toBe(
      'INVITE_TOKEN_INVALID',
    );
    await expectNoAccess(person.session, second);
    expect(await usersOf(person.email)).toEqual(before);
    await expectRole(await signin(person.email), first, 'items');
  });
});

describe('Two companies and one person (e2e)', () => {
  it('two companies inviting one new email share one account', async () => {
    const email = newEmail();
    const early = await invite(first, email, 'items');
    const late = await invite(second, email, 'accounts');
    expect(await usersOf(email)).toHaveLength(1);
    const check = await http().get(`/invite/check/${late.token}`).expect(200);
    expect(check.body.requires_signin).toBe(false);

    // The one invited later is accepted first; the other stays open.
    await accept(late.token).expect(201);
    const [user] = await usersOf(email);
    expect(await membershipsOf(user.id)).toEqual([second.tenantId]);
    expect(await invitesOf(first, email)).toHaveLength(1);
    const session = await signin(email);
    await expectRole(session, second, 'accounts');
    await expectNoAccess(session, first);

    const refused = await accept(early.token, OTHER_PASSWORD);
    expect(errorType(refused)).toBe('INVITE_SIGNIN_REQUIRED');
    await join(early.token, session).expect(200);

    expect(await usersOf(email)).toHaveLength(1);
    await expectRole(session, first, 'items');
    await expectRole(session, second, 'accounts');
  });

  it('cancelling one of two invitations keeps the other', async () => {
    const email = newEmail();
    const kept = await invite(first, email);
    const cancelled = await invite(second, email);
    await remove(second, cancelled.id);

    expect(errorType(await accept(cancelled.token))).toBe(
      'INVITE_TOKEN_INVALID',
    );
    await accept(kept.token).expect(201);
    const session = await signin(email);
    await expectRole(session, first, 'items');
    await expectNoAccess(session, second);
  });

  it('somebody removed and invited again gets the new role', async () => {
    const person = await member('items');
    const before = await invite(second, person.email, 'items');
    await join(before.token, person.session).expect(200);
    // This caches the old role.
    await expectRole(person.session, second, 'items');

    await remove(second, before.id);
    await expectNoAccess(person.session, second);
    await expectRole(person.session, first, 'items');

    const again = await invite(second, person.email, 'accounts');
    await expectNoAccess(person.session, second);
    await join(again.token, person.session).expect(200);
    await expectRole(person.session, second, 'accounts');
    await expectRole(person.session, first, 'items');
    expect(await usersOf(person.email)).toHaveLength(1);
  });
});

describe('One company changing a member of two (e2e)', () => {
  const inBoth = async () => {
    const person = await member('items');
    const { token, id } = await invite(second, person.email, 'accounts');
    await join(token, person.session).expect(200);
    return { ...person, secondId: id };
  };

  it('deactivating ends the access to that company only', async () => {
    const person = await inBoth();
    const [before] = await usersOf(person.email);
    const made = await asOwner(first, http().post('/api-keys/generate'))
      .send({ name: 'Deactivated member key' })
      .expect(201);
    // Members of this role can't make keys, so the owner's becomes theirs.
    await knex()('api_keys')
      .where({ id: made.body.id })
      .update({ userId: person.userId });
    const withKey = () =>
      http().get('/items').set('Authorization', `Bearer ${made.body.key}`);
    await withKey().expect(200);
    // This caches what they may do.
    await expectRole(person.session, first, 'items');

    await setActive(first, person.tenantUserId, false);
    const refused = await as(person.session, first, http().get('/items'));
    expect(refused.status).toBe(403);
    expect(errorType(refused)).toBe('MEMBER_INACTIVE');
    expect(errorType(await withKey())).toBe('MEMBER_INACTIVE');
    await expectRole(person.session, second, 'accounts');
    expect((await usersOf(person.email))[0].active).toBe(before.active);

    // Signing in leads to the company that is left.
    const signedIn = await http()
      .post('/auth/signin')
      .send({ email: person.email, password: PASSWORD })
      .expect(201);
    expect(signedIn.body.organization_id).toBe(second.organizationId);

    await setActive(first, person.tenantUserId, true);
    await expectRole(person.session, first, 'items');
    await withKey().expect(200);
  });

  it('nor does another selected company open the way to it', async () => {
    const person = await inBoth();
    // An owner may do these to a company other than the selected one.
    await knex()('user_tenants')
      .where({ userId: person.userId, tenantId: first.tenantId })
      .update({ role: 'owner' });
    await setActive(first, person.tenantUserId, false);

    const path = `/workspaces/${first.organizationId}`;
    for (const send of [
      () => http().put(`${path}/inactivate`),
      () => http().put(`${path}/activate`),
      () => http().delete(path),
    ]) {
      const res = await as(person.session, second, send());
      expect([res.status, errorType(res)]).toEqual([403, 'MEMBER_INACTIVE']);
    }
    const tenant = await knex()('tenants').where({ id: first.tenantId });
    expect(tenant[0].isInactive).toBeFalsy();
    expect(tenant[0].isDeleting).toBeFalsy();

    // It is listed, but nothing of its books is shown.
    const list = await http()
      .get('/workspaces')
      .set('Authorization', `Bearer ${person.session}`)
      .expect(200);
    const row = (company: Company) =>
      list.body.find((r: any) => r.organization_id === company.organizationId);
    expect(row(first).is_access_deactivated).toBe(true);
    expect(row(first).total_assets).toBeUndefined();
    expect(row(first).formatted_total_assets).toBe('-');
    expect(row(second).is_access_deactivated).toBe(false);
    expect(row(second).formatted_total_assets).not.toBe('-');

    // Other specs share this company, which has one owner.
    await knex()('user_tenants')
      .where({ userId: person.userId, tenantId: first.tenantId })
      .update({ role: 'member' });
  });

  it('a company can not undo what another one decided', async () => {
    const person = await inBoth();
    await setActive(first, person.tenantUserId, false);
    await setActive(second, person.secondId, false);
    await setActive(second, person.secondId, true);

    await expectRole(person.session, second, 'accounts');
    const refused = await as(person.session, first, http().get('/items'));
    expect(errorType(refused)).toBe('MEMBER_INACTIVE');
  });

  it('the only company of a member still closes the account', async () => {
    const person = await member();
    await setActive(first, person.tenantUserId, false);
    await http()
      .post('/auth/signin')
      .send({ email: person.email, password: PASSWORD })
      .expect(401);
    await setActive(first, person.tenantUserId, true);
    await expectRole(await signin(person.email), first, 'items');
  });

  it('a new name stays in the company, and a new email is refused', async () => {
    const person = await inBoth();
    const before = await usersOf(person.email);
    const edit = (email: string) =>
      asOwner(second, http().put(`/users/${person.secondId}`)).send({
        firstName: 'Renamed',
        lastName: 'Here',
        email,
        roleId: second.roles.accounts,
      });
    await edit(person.email).expect(200);
    expect(await listed(second, person.secondId)).toMatchObject({
      first_name: 'Renamed',
    });
    expect(errorType(await edit(newEmail()))).toBe('EMAIL_READ_ONLY');
    expect(await usersOf(person.email)).toEqual(before);
  });
});

describe('Cancelling while the invitation is accepted (e2e)', () => {
  type Sync = SyncTenantAcceptInviteSubscriber['syncTenantAcceptInvite'];
  afterEach(() => jest.restoreAllMocks());

  /** Runs once an acceptance has reached the users table of the company. */
  const duringAccept = (step: (sync: () => Promise<void>) => Promise<void>) => {
    const subscriber = app.get(SyncTenantAcceptInviteSubscriber, {
      strict: false,
    });
    const sync: Sync = subscriber.syncTenantAcceptInvite.bind(subscriber);
    return jest
      .spyOn(subscriber, 'syncTenantAcceptInvite')
      .mockImplementationOnce((payload) => step(() => sync(payload)));
  };
  /** The company closed the user, which it does before it waits for accounts. */
  const untilClosed = async (company: Company, id: number) => {
    for (let i = 0; i < 100; i++) {
      if (!(await listed(company, id))?.active) return;
      await sleep(50);
    }
    throw new Error('The user was not closed in time.');
  };
  /** Keeps the accounts locked while `step` runs. */
  const whileLocked = (email: string, step: (trx: Knex) => Promise<void>) =>
    knex().transaction(async (trx) => {
      await trx('users').where({ email }).forUpdate();
      await step(trx);
    });
  /** Sends the request now, not when it is awaited. */
  const start = (req: request.Test) => req.then((res) => res);

  const existing = async () => {
    const person = await member();
    const { token, id } = await invite(second, person.email);
    return {
      email: person.email,
      id,
      enter: () => join(token, person.session),
    };
  };
  const unknown = async () => {
    const email = newEmail();
    const { token, id } = await invite(second, email);
    return { email, id, enter: () => accept(token) };
  };
  const unprovenGuest = async () => {
    const person = await member();
    await knex()('users')
      .where({ id: person.userId })
      .update({ emailProvenAt: null });
    const { token, id } = await invite(second, person.email);
    return { email: person.email, id, enter: () => claim(token) };
  };
  const people = [
    ['somebody with an account', existing, 1],
    ['a new person', unknown, 0],
    ['an account with an unproven email', unprovenGuest, 1],
  ] as const;

  const expectOutside = async (email: string, accounts: number) => {
    const users = await usersOf(email);
    expect(users).toHaveLength(accounts);
    for (const { id } of users)
      expect(await membershipsOf(id)).toEqual([first.tenantId]);
    expect(await invitesOf(second, email)).toHaveLength(0);
  };

  it.each(people)('cancelled first: %s is refused', async (_n, make, left) => {
    const { email, id, enter } = await make();
    let removed: Promise<request.Response>;
    let entered: Promise<request.Response>;
    await whileLocked(email, async () => {
      removed = start(asOwner(second, http().delete(`/users/${id}`)));
      await untilClosed(second, id);
      entered = start(enter());
      await sleep(500);
    });
    expect((await removed).status).toBe(200);
    const refused = await entered;
    expect([refused.status, errorType(refused)]).toEqual([
      400,
      'INVITE_TOKEN_INVALID',
    ]);
    await expectOutside(email, left);
  });

  it.each(people)(
    'cancelled before the company knows: %s is refused',
    async (_n, make, left) => {
      const { email, id, enter } = await make();
      let removed: Promise<request.Response>;
      duringAccept(async (sync) => {
        removed = start(asOwner(second, http().delete(`/users/${id}`)));
        await untilClosed(second, id);
        await sync();
      });
      const refused = await enter();
      expect([refused.status, errorType(refused)]).toEqual([
        400,
        'INVITE_TOKEN_INVALID',
      ]);
      expect((await removed).status).toBe(200);
      await expectOutside(email, left);
    },
  );

  it.each(people)(
    'cancelled once the company knows: %s is out again',
    async (_n, make, left) => {
      const { email, id, enter } = await make();
      let removed: Promise<request.Response>;
      duringAccept(async (sync) => {
        await sync();
        removed = start(asOwner(second, http().delete(`/users/${id}`)));
        await untilClosed(second, id);
      });
      expect((await enter()).status).toBeLessThan(300);
      expect((await removed).status).toBe(200);
      await expectOutside(email, left);
    },
  );

  it('at the same moment, whoever comes first', async () => {
    for (const [, make, left] of [...people, ...people, ...people]) {
      const { email, id, enter } = await make();
      const [removed, entered] = await Promise.all([
        start(asOwner(second, http().delete(`/users/${id}`))),
        start(enter()),
      ]);
      expect(removed.status).toBe(200);
      expect([200, 201, 400]).toContain(entered.status);
      await expectOutside(email, left);
    }
  });

  it('deactivated before the company knows: the person is refused', async () => {
    const { email, id, enter } = await existing();
    let changed: Promise<request.Response>;
    duringAccept(async (sync) => {
      changed = start(asOwner(second, http().put(`/users/${id}/inactivate`)));
      for (let i = 0; i < 100; i++) {
        if (!(await listed(second, id)).active) break;
        await sleep(50);
      }
      await sync();
    });
    expect(errorType(await enter())).toBe('INVITE_TOKEN_INVALID');
    expect((await changed).status).toBe(200);
    await expectOutside(email, 1);
  });

  it.each(people)(
    'a failure in the company leaves the invitation of %s as it was',
    async (_n, make) => {
      const { email, enter } = await make();
      const before = await usersOf(email);
      const invites = await invitesOf(second, email);
      duringAccept(async () => {
        throw new Error('The company cannot be reached.');
      });
      expect((await enter()).status).toBe(500);
      expect(await usersOf(email)).toEqual(before);
      expect(await invitesOf(second, email)).toEqual(invites);
      expect(await membershipsOf(before[0].id)).not.toContain(second.tenantId);
      expect((await enter()).status).toBeLessThan(300);
    },
  );

  /** The acceptance ends with an error after every step was done. */
  const failAtTheEnd = (saved: boolean) => {
    // More than one module provides the service, so mock all its instances.
    const accounts = InviteAccountsService.prototype;
    const transaction = accounts.transaction;
    const lost = () => new Error('The connection was lost.');
    jest.spyOn(accounts, 'transaction').mockImplementationOnce(async function (
      this: InviteAccountsService,
      work,
    ) {
      await transaction.call(this, async (trx: Knex.Transaction) => {
        await work(trx);
        if (!saved) throw lost();
      });
      throw lost();
    });
  };

  it.each(people)(
    'when saving fails at the very end, %s is still invited',
    async (_n, make) => {
      const { email, id, enter } = await make();
      const before = await listed(second, id);
      failAtTheEnd(false);
      expect((await enter()).status).toBe(500);
      const { updated_at: _was, ...invited } = before;
      expect(await listed(second, id)).toMatchObject(invited);
      expect(await invitesOf(second, email)).toHaveLength(1);

      expect((await enter()).status).toBeLessThan(300);
      expect((await listed(second, id)).is_invite_accepted).toBe(true);
    },
  );

  it('an acceptance that was saved after all stays', async () => {
    const { email, id, enter } = await existing();
    failAtTheEnd(true);
    expect((await enter()).status).toBe(500);
    expect((await listed(second, id)).is_invite_accepted).toBe(true);
    const [user] = await usersOf(email);
    expect(await membershipsOf(user.id)).toContain(second.tenantId);
  });

  it('an account closed meanwhile can not join', async () => {
    const { email, enter } = await existing();
    let entered: Promise<request.Response>;
    await whileLocked(email, async (trx) => {
      entered = start(enter());
      await sleep(500);
      await trx('users').where({ email }).update({ active: false });
    });
    const refused = await entered;
    expect([refused.status, errorType(refused)]).toEqual([
      403,
      'INVITE_ACCOUNT_INACTIVE',
    ]);
    const [user] = await usersOf(email);
    expect(await membershipsOf(user.id)).toEqual([first.tenantId]);
  });

  it('takes away a membership the company has no user for', async () => {
    const { email, id } = await existing();
    const [user] = await usersOf(email);
    await knex()('user_tenants').insert({
      userId: user.id,
      tenantId: second.tenantId,
      role: 'member',
    });
    await remove(second, id);
    await expectOutside(email, 1);
  });
});

describe('Removing somebody when a step fails (e2e)', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['a member of two companies', true],
    ['a member of one', false],
  ])('ends the access of %s, and works when repeated', async (_n, both) => {
    const person = await member();
    if (both) {
      const { token } = await invite(second, person.email);
      await join(token, person.session).expect(200);
    }
    jest
      .spyOn(InviteAccountsService.prototype, 'remove')
      .mockRejectedValueOnce(new Error('The database cannot be reached.'));

    const failed = await asOwner(
      first,
      http().delete(`/users/${person.tenantUserId}`),
    );
    expect(failed.status).toBe(500);
    expect(await membershipsOf(person.userId)).toContain(first.tenantId);
    const refused = await as(person.session, first, http().get('/items'));
    expect([refused.status, errorType(refused)]).toEqual([
      403,
      'MEMBER_INACTIVE',
    ]);
    const user = await listed(first, person.tenantUserId);
    expect(Boolean(user.active)).toBe(false);

    await remove(first, person.tenantUserId);
    expect(await listed(first, person.tenantUserId)).toBeUndefined();
    expect(await membershipsOf(person.userId)).toEqual(
      both ? [second.tenantId] : [],
    );
    expect(await usersOf(person.email)).toHaveLength(both ? 1 : 0);
    const events = await knex()('ob_auth_events').where({
      event: 'user_deleted',
      userId: person.userId,
    });
    expect(events).toHaveLength(1);
  });

  it.each([CreditNote.name, VendorCredit.name])(
    'changes nothing when a %s refers to the person',
    async (name) => {
      const person = await member();
      const cls = app.get(ClsService);
      const inCompany = (work: (table: () => any) => Promise<unknown>) =>
        cls.runWith(
          { organizationId: first.organizationId } as any,
          async () => {
            await cls.resolveProxyProviders();
            const model = app.get(name, { strict: false });
            return work(() => model().knexQuery());
          },
        );
      let creditId: number;
      await inCompany(async (table) => {
        [creditId] = await table().insert({ userId: person.tenantUserId });
      });
      try {
        const refused = await asOwner(
          first,
          http().delete(`/users/${person.tenantUserId}`),
        );
        expect([refused.status, errorType(refused)]).toEqual([
          409,
          'USER_HAS_ASSOCIATED_TRANSACTIONS',
        ]);
        await as(person.session, first, http().get('/items')).expect(200);
      } finally {
        await inCompany((table) => table().where({ id: creditId }).delete());
      }
      await remove(first, person.tenantUserId);
    },
  );
});

describe('Removing somebody from their last company (e2e)', () => {
  it('keeps the invitation of another company', async () => {
    const person = await member();
    const { token, id } = await invite(second, person.email, 'accounts');
    const [before] = await invitesOf(second, person.email);
    await remove(first, person.tenantUserId);

    // The account is gone, the link is not.
    const [row, ...others] = await usersOf(person.email);
    expect(others).toHaveLength(0);
    expect(Number(row.id)).not.toBe(person.userId);
    expect(row.password).toBeNull();
    expect(await invitesOf(second, person.email)).toEqual([
      { ...before, userId: row.id },
    ]);
    expect(await listed(second, id)).toMatchObject({
      is_invite_accepted: false,
      is_invite_expired: false,
    });
    await http()
      .post('/auth/signin')
      .send({ email: person.email, password: PASSWORD })
      .expect(401);

    const check = await http().get(`/invite/check/${token}`).expect(200);
    expect(check.body.requires_signin).toBe(false);
    await accept(token, OTHER_PASSWORD).expect(201);
    const session = await signin(person.email, OTHER_PASSWORD);
    await expectRole(session, second, 'accounts');
    await expectNoAccess(session, first);
  });

  it('while they accept the other one ends in that company alone', async () => {
    for (let i = 0; i < 4; i++) {
      const person = await member();
      const { token } = await invite(second, person.email);
      const [removed, joined] = await Promise.all([
        asOwner(first, http().delete(`/users/${person.tenantUserId}`)).then(
          (res) => res,
        ),
        join(token, person.session).then((res) => res),
      ]);
      expect(removed.status).toBe(200);
      // Removed first: their account is gone, and the link makes a new one.
      if (joined.status !== 200) await accept(token).expect(201);
      const users = await usersOf(person.email);
      expect(users).toHaveLength(1);
      expect(await membershipsOf(users[0].id)).toEqual([second.tenantId]);
      await expectRole(await signin(person.email), second, 'items');
    }
  });

  it('by both companies at the same moment removes the account', async () => {
    const person = await member();
    const { token, id } = await invite(second, person.email);
    await join(token, person.session).expect(200);
    await Promise.all([
      remove(first, person.tenantUserId).then((res) => res),
      remove(second, id).then((res) => res),
    ]);
    expect(await usersOf(person.email)).toHaveLength(0);
    expect(await membershipsOf(person.userId)).toEqual([]);
  });
});

describe('The link of an invitation (e2e)', () => {
  it('is only in the mail, not in what the company gets to see', async () => {
    const email = newEmail();
    const { body, id, token } = await invite(second, email);
    const bulk = await asOwner(second, http().post('/invite/bulk'))
      .send({
        invites: [{ email: newEmail(), roleId: second.roles.items }],
      })
      .expect(201);
    const [{ token: bulkToken }] = await invitesOf(
      second,
      bulk.body.invited_users[0].email,
    );
    // A new link can be sent again after some minutes only.
    const database = `${process.env.TENANT_DB_NAME_PERFIX}${second.organizationId}`;
    await knex().raw(
      `UPDATE \`${database}\`.\`USERS\` SET INVITED_AT = '2020-01-01' WHERE ID = ?`,
      [id],
    );
    const resent = await asOwner(
      second,
      http().post(`/invite/users/${id}/resend`),
    ).expect(201);
    const [{ token: resentToken }] = await invitesOf(second, email);
    expect(resentToken).not.toBe(token);

    const seen = [body, bulk.body, resent.body];
    for (const path of ['/users', `/users/${id}`, '/audit-logs']) {
      const res = await asOwner(second, http().get(path)).expect(200);
      expect(JSON.stringify(res.body)).toContain(email);
      seen.push(res.body);
    }
    for (const secret of [token, bulkToken, resentToken]) {
      expect(secret).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(seen)).not.toContain(secret);
    }
  });
});

describe('Claiming an account whose email is not proven (e2e)', () => {
  const loginOf = (id: number) => knex()('users').where({ id }).first();
  const factorTables = [
    'users_two_factor',
    'users_two_factor_recovery_codes',
    'users_webauthn_credentials',
    'auth_webauthn_challenges',
  ];
  /** Everything about the login that a claim changes. */
  const accessOf = async ({
    userId,
    email,
  }: {
    userId: number;
    email: string;
  }) =>
    JSON.parse(
      JSON.stringify([
        await loginOf(userId),
        ...(await Promise.all(
          [...factorTables, 'auth_two_factor_challenges', 'api_keys'].map(
            (table) => knex()(table).where({ userId }),
          ),
        )),
        await knex()('password_resets').where({ email }),
        await invitesOf(second, email),
        await membershipsOf(userId),
      ]),
    );

  const unproven = async (values: object = {}) => {
    const person = await member();
    await knex()('users')
      .where({ id: person.userId })
      .update({ emailProvenAt: null, ...values });
    return person;
  };
  const now = () => ({ createdAt: new Date(), updatedAt: new Date() });
  const addAuthenticator = (userId: number) =>
    knex()('users_two_factor').insert({
      userId,
      secret: 'not-a-real-secret',
      enabledAt: new Date(),
      ...now(),
    });
  const addPasskey = (userId: number) =>
    knex()('users_webauthn_credentials').insert({
      userId,
      name: 'Key',
      credentialId: randomBytes(16).toString('hex'),
      publicKey: 'not-a-real-key',
      counter: 0,
      ...now(),
    });
  /**
   * Every way in there is, short of an enrolled factor: a Google link, a key, a
   * reset link, an open sign-in and what a dropped enrollment left.
   */
  const withEveryWayIn = async () => {
    const person = await unproven({
      googleId: `g-${randomBytes(8).toString('hex')}`,
    });
    const { userId, email } = person;
    // With a factor for now, so that the sign-in stops at the second step.
    await addAuthenticator(userId);
    await knex()('users_two_factor_recovery_codes').insert({
      userId,
      codeHash: randomBytes(32).toString('hex'),
      createdAt: new Date(),
    });
    const resetToken = randomBytes(32).toString('hex');
    await knex()('password_resets').insert({
      email,
      token: resetToken,
      createdAt: new Date(),
    });
    const apiKey = `bc_${randomBytes(24).toString('hex')}`;
    await knex()('api_keys').insert({
      keyHash: createHash('sha256').update(apiKey).digest('hex'),
      keyPrefix: apiKey.slice(0, 8),
      name: 'Key',
      userId,
      tenantId: first.tenantId,
      createdAt: new Date(),
    });
    // The password was right; the second step is still open.
    const signinRes = await http()
      .post('/auth/signin')
      .send({ email, password: PASSWORD })
      .expect(201);
    const challengeToken = String(signinRes.body.challenge_token);
    expect(signinRes.body.access_token).toBeUndefined();
    await knex()('users_two_factor').where({ userId }).update({
      secret: null,
      enabledAt: null,
      pendingSecret: 'not-a-real-secret',
      pendingCreatedAt: new Date(),
    });
    return { ...person, apiKey, resetToken, challengeToken };
  };
  const withKey = (key: string) =>
    http()
      .get('/items')
      .set('Authorization', `Bearer ${key}`)
      .set('organization-id', first.organizationId);

  it('leaves the new password as the only way in', async () => {
    const person = await withEveryWayIn();
    const { token, id } = await invite(second, person.email, 'accounts');
    const check = await http().get(`/invite/check/${token}`).expect(200);
    expect(check.body).toMatchObject({
      requires_signin: true,
      accept_mode: 'set_password',
    });
    await as(person.session, first, http().get('/items')).expect(200);
    await withKey(person.apiKey).expect(200);

    const joined = await join(token, person.session);
    expect([joined.status, errorType(joined)]).toEqual([
      400,
      'INVITE_PASSWORD_REQUIRED',
    ]);
    const res = await claim(token).expect(200);
    expect(res.body).toEqual({ organization_id: second.organizationId });

    expect(await loginOf(person.userId)).toMatchObject({
      googleId: null,
      emailProvenAt: expect.anything(),
      email: person.email,
    });
    for (const table of factorTables)
      expect(await knex()(table).where({ userId: person.userId })).toEqual([]);
    await as(person.session, first, http().get('/items')).expect(401);
    await withKey(person.apiKey).expect(401);
    const reset = await http()
      .post(`/auth/reset_password/${person.resetToken}`)
      .send({ password: PASSWORD });
    expect(reset.status).toBe(400);
    const step = await http()
      .post('/auth/signin/2fa')
      .send({ challengeToken: person.challengeToken, code: '000000' });
    expect(step.body.errors?.[0]?.type).toMatch(/CHALLENGE/);
    await http()
      .post('/auth/signin')
      .send({ email: person.email, password: PASSWORD })
      .expect(401);

    const session = await signin(person.email, OTHER_PASSWORD);
    await expectRole(session, first, 'items');
    await expectRole(session, second, 'accounts');
    expect(await listed(second, id)).toMatchObject({
      is_invite_accepted: true,
      system_user_id: person.userId,
    });
    // The link works once.
    expect(errorType(await claim(token))).toBe('INVITE_TOKEN_INVALID');
  });

  it('is how a login joins that only used its confirmation link', async () => {
    const verifyToken = randomBytes(64).toString('hex');
    const person = await unproven({ verifyToken, verified: false });
    const confirmed = await http()
      .post('/auth/signup/verify')
      .send({ email: person.email, token: verifyToken });
    expect(confirmed.status).toBeLessThan(300);
    expect(await loginOf(person.userId)).toMatchObject({
      verified: 1,
      emailProvenAt: null,
    });

    const { token } = await invite(second, person.email);
    const check = await http().get(`/invite/check/${token}`).expect(200);
    expect(check.body.accept_mode).toBe('set_password');
    expect(errorType(await join(token, person.session))).toBe(
      'INVITE_PASSWORD_REQUIRED',
    );
    await claim(token).expect(200);
    await expectRole(
      await signin(person.email, OTHER_PASSWORD),
      second,
      'items',
    );
  });

  it('refuses an account with a proven email', async () => {
    const person = await member();
    const { token } = await invite(second, person.email);
    const check = await http().get(`/invite/check/${token}`).expect(200);
    expect(check.body.accept_mode).toBe('join');
    const before = await accessOf(person);

    const res = await claim(token);
    expect([res.status, errorType(res)]).toEqual([
      400,
      'INVITE_SIGNIN_REQUIRED',
    ]);
    expect(await accessOf(person)).toEqual(before);
    await join(token, person.session).expect(200);
  });

  it('refuses a new person', async () => {
    const email = newEmail();
    const { token } = await invite(second, email);
    const check = await http().get(`/invite/check/${token}`).expect(200);
    expect(check.body).toMatchObject({
      requires_signin: false,
      accept_mode: 'new_account',
    });
    expect(errorType(await claim(token))).toBe('INVITE_TOKEN_INVALID');
    await accept(token).expect(201);
  });

  it('refuses a login that has another email by now', async () => {
    const person = await unproven();
    const { token } = await invite(second, person.email);
    const accented = person.email.replace('multi', 'm\u00falti');

    for (const email of [newEmail(), accented]) {
      await knex()('users').where({ id: person.userId }).update({ email });
      const before = await accessOf({ ...person, email });
      const check = await http().get(`/invite/check/${token}`).expect(200);
      expect(check.body).toMatchObject({
        requires_signin: true,
        accept_mode: 'confirm_email',
      });
      expect(errorType(await claim(token))).toBe('INVITE_SIGNIN_REQUIRED');
      expect(errorType(await join(token, person.session))).toBe(
        'INVITE_PASSWORD_REQUIRED',
      );
      expect(await accessOf({ ...person, email })).toEqual(before);
    }
  });

  it.each([
    ['an authenticator app', addAuthenticator],
    ['a passkey', addPasskey],
  ])('refuses a login with %s, and changes nothing', async (_name, add) => {
    const person = await withEveryWayIn();
    await knex()('users_two_factor').where({ userId: person.userId }).delete();
    await add(person.userId);
    const { token } = await invite(second, person.email);
    const check = await http().get(`/invite/check/${token}`).expect(200);
    expect(check.body).toMatchObject({
      requires_signin: true,
      accept_mode: 'contact_admin',
    });
    const before = await accessOf(person);

    const res = await claim(token);
    expect([res.status, errorType(res)]).toEqual([
      403,
      'INVITE_ADMIN_REQUIRED',
    ]);
    expect(await accessOf(person)).toEqual(before);
    // Once an operator marked the email as proven, its owner joins.
    await knex()('users')
      .where({ id: person.userId })
      .update({ emailProvenAt: new Date() });
    await join(token, person.session).expect(200);
  });

  it('refuses a member, a closed account and a weak password', async () => {
    const person = await unproven();
    const { token } = await invite(second, person.email);
    const membership = { userId: person.userId, tenantId: second.tenantId };
    await knex()('user_tenants').insert({ ...membership, role: 'member' });
    const asMember = await accessOf(person);
    expect(errorType(await claim(token))).toBe('INVITE_ALREADY_MEMBER');
    expect(await accessOf(person)).toEqual(asMember);
    await knex()('user_tenants').where(membership).delete();

    await knex()('users').where({ id: person.userId }).update({ active: 0 });
    const closed = await accessOf(person);
    expect(errorType(await claim(token))).toBe('INVITE_ACCOUNT_INACTIVE');
    expect(await accessOf(person)).toEqual(closed);
    await knex()('users').where({ id: person.userId }).update({ active: 1 });

    expect((await claim(token, 'short')).status).toBe(400);
    await claim(token).expect(200);
  });

  it('changes nothing when the last step fails', async () => {
    const person = await withEveryWayIn();
    const { token } = await invite(second, person.email);
    const before = await accessOf(person);
    const subscriber = app.get(SyncTenantAcceptInviteSubscriber, {
      strict: false,
    });
    const sync = jest
      .spyOn(subscriber, 'syncTenantAcceptInvite')
      .mockRejectedValueOnce(new Error('The company cannot be reached.'));

    expect((await claim(token)).status).toBe(500);
    expect(sync).toHaveBeenCalledTimes(1);
    sync.mockRestore();
    expect(await accessOf(person)).toEqual(before);
    await as(person.session, first, http().get('/items')).expect(200);
    await withKey(person.apiKey).expect(200);
    await claim(token).expect(200);
  });

  it('works once when sent twice at the same moment', async () => {
    const person = await unproven();
    const { token } = await invite(second, person.email);
    const results = await Promise.all([
      claim(token, OTHER_PASSWORD),
      claim(token, OTHER_PASSWORD),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 400]);
    expect(await membershipsOf(person.userId)).toHaveLength(2);
    await signin(person.email, OTHER_PASSWORD);
  });
});
