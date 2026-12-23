import request = require('supertest');
import { randomBytes } from 'crypto';
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { SystemUser } from '../src/modules/System/models/SystemUser';
import { AuthGoogleSigninService } from '../src/modules/Auth/commands/AuthGoogleSignin.service';
import { AuthSigninService } from '../src/modules/Auth/commands/AuthSignin.service';
import { AuthApiKeyAuthorizeService } from '../src/modules/Auth/commands/AuthApiKeyAuthorization.service';
import { hashApiKey } from '../src/modules/Auth/Auth.utils';
import { PaymentSettlementService } from '../src/modules/ob/Payments/PaymentSettlement.service';
import { TenantUser } from '../src/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { TenantModel } from '../src/modules/System/models/TenantModel';
import { withoutPendingInvites } from '../src/modules/ob/PendingInvites/pendingInvites';

/**
 * Evenbooks: an invitation nobody accepted, expired or not, is not an active
 * account. Accounts that joined a company keep working, whatever their
 * `invite_accepted_at` says.
 */
const PASSWORD = 'Pending-invite-pass-1';
const HOUR = 60 * 60 * 1000;

const http = () => request(app.getHttpServer());
const knex = () => app.get<Knex>(SystemKnexConnection);
const authed = (req: request.Test) =>
  req
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);
const newEmail = () =>
  `pending-${faker.string.alphanumeric(12).toLowerCase()}@example.com`;
const googleProfile = (
  email: string,
  id = `g-${randomBytes(8).toString('hex')}`,
) => ({ id, emails: [{ value: email, verified: true }], name: {} }) as any;

const userRow = (id: number) => knex()('users').where({ id }).first();
const resetRows = (email: string) => knex()('password_resets').where({ email });
/** The latest one: `inviteElsewhere` is of a company without a database. */
const inviteOf = (userId: number) =>
  knex()('user_invites').where({ userId }).orderBy('id', 'desc').first();
const ageInvite = (userId: number, hours: number) =>
  knex()('user_invites')
    .where({ userId })
    .update({ createdAt: new Date(Date.now() - hours * HOUR) });
const signin = (email: string, password = PASSWORD) =>
  http().post('/auth/signin').send({ email, password });
const requestReset = (email: string) =>
  http().post('/auth/send_reset_password').send({ email });
const errorType = (res: request.Response) => res.body?.errors?.[0]?.type;

const invite = async (email = newEmail()) => {
  const res = await authed(http().patch('/invite'))
    .send({ email, roleId: 2 })
    .expect(200);
  const id = Number(res.body.invited_user.id);
  const systemUser = await knex()('users')
    .where({ email })
    .orderBy('id', 'desc')
    .first();
  return { email, id, systemUserId: Number(systemUser.id) };
};
const accept = async (userId: number) => {
  const { token } = await inviteOf(userId);
  return http()
    .post(`/invite/accept/${token}`)
    .send({ firstName: 'New', lastName: 'Member', password: PASSWORD });
};
/** Runs `fn` on the shared company's own users table. */
const inOrganization = (
  fn: (users: () => typeof TenantUser) => Promise<unknown>,
) => {
  const cls = app.get(ClsService);
  return cls.runWith({ organizationId: orgainzationId } as any, async () => {
    await cls.resolveProxyProviders();
    return fn(app.get(TenantUser.name, { strict: false }));
  });
};
const listed = async (id: number) => {
  const res = await authed(http().get('/users')).expect(200);
  return res.body.find((row: any) => row.id === id);
};
const oneUser = async (id: number) =>
  (await authed(http().get(`/users/${id}`)).expect(200)).body;

/** A member of the shared company who joined through an invitation. */
const joinedMember = async () => {
  const user = await invite();
  const res = await accept(user.systemUserId);
  expect(res.status).toBe(201);
  return user;
};

/** The same person, invited to a second company and not joined yet. */
const inviteElsewhere = async (email: string) => {
  const [tenantId] = await knex()('tenants').insert({
    organizationId: `pending-${randomBytes(6).toString('hex')}`,
  });
  const [userId] = await knex()('users').insert({
    email,
    active: true,
    verified: true,
    tenantId,
  });
  await knex()('user_invites').insert({
    email,
    tenantId,
    userId,
    token: randomBytes(32).toString('hex'),
    createdAt: new Date(),
  });
  return Number(userId);
};

describe('Expired invitations in the users API (e2e)', () => {
  it('follows an invitation from sent to expired, resent and accepted', async () => {
    const user = await invite();
    expect(await listed(user.id)).toMatchObject({
      is_invite_accepted: false,
      is_invite_expired: false,
    });

    await ageInvite(user.systemUserId, 23);
    expect((await listed(user.id)).is_invite_expired).toBe(false);

    await ageInvite(user.systemUserId, 25);
    expect((await listed(user.id)).is_invite_expired).toBe(true);
    expect((await oneUser(user.id)).is_invite_expired).toBe(true);
    const expired = await inviteOf(user.systemUserId);
    const refused = await accept(user.systemUserId);
    expect(refused.status).toBe(400);

    // The resend limit counts five minutes from the last mail.
    await authed(http().post(`/invite/users/${user.id}/resend`)).expect(400);
    await inOrganization(async (tenantUsers) => {
      await tenantUsers()
        .query()
        .findById(user.id)
        .patch({ invitedAt: new Date(Date.now() - 25 * HOUR) });
    });
    const resent = await authed(http().post(`/invite/users/${user.id}/resend`));
    expect([200, 201]).toContain(resent.status);
    expect((await inviteOf(user.systemUserId)).token).not.toBe(expired.token);
    expect((await listed(user.id)).is_invite_expired).toBe(false);

    expect((await accept(user.systemUserId)).status).toBe(201);
    expect(await listed(user.id)).toMatchObject({
      active: 1,
      is_invite_accepted: true,
      is_invite_expired: false,
    });
    await signin(user.email).expect(201);
  });

  it('counts a pending user without a token as expired', async () => {
    const user = await invite();
    await knex()('user_invites').where({ userId: user.systemUserId }).delete();

    expect((await listed(user.id)).is_invite_expired).toBe(true);
  });
});

describe('An unaccepted invitation is not an account (e2e)', () => {
  it.each([
    ['open', 0],
    ['expired', 48],
  ])('ignores a password reset while the invitation is %s', async (_n, age) => {
    const user = await invite();
    await ageInvite(user.systemUserId, age);
    const before = await userRow(user.systemUserId);

    const pending = await requestReset(user.email);
    const unknown = await requestReset(newEmail());
    expect(pending.status).toBe(unknown.status);
    expect(pending.body).toEqual(unknown.body);
    expect(await resetRows(user.email)).toHaveLength(0);
    expect(await userRow(user.systemUserId)).toEqual(before);
  });

  it('refuses a reset link issued earlier, and leaves the account as it was', async () => {
    const user = await invite();
    const before = await userRow(user.systemUserId);
    const token = randomBytes(32).toString('hex');
    await knex()('password_resets').insert({
      email: user.email,
      token,
      createdAt: new Date(),
    });
    const res = await http()
      .post(`/auth/reset_password/${token}`)
      .send({ password: PASSWORD });
    expect(res.status).toBe(400);
    expect(errorType(res)).toBe('TOKEN_INVALID');
    expect(await userRow(user.systemUserId)).toEqual(before);
    expect(await resetRows(user.email)).toHaveLength(0);
    // The invitation itself still works.
    expect((await accept(user.systemUserId)).status).toBe(201);
    await signin(user.email).expect(201);
  });

  it('refuses Google sign-in until the invitation is accepted', async () => {
    const user = await invite();
    const before = await userRow(user.systemUserId);
    const google = app.get(AuthGoogleSigninService);
    const profile = googleProfile(user.email);

    await expect(google.validateGoogleProfile(profile)).rejects.toMatchObject({
      response: { errors: [{ type: 'INVITATION_PENDING' }] },
    });
    await ageInvite(user.systemUserId, 48);
    await expect(google.validateGoogleProfile(profile)).rejects.toMatchObject({
      response: { errors: [{ type: 'INVITATION_PENDING' }] },
    });
    expect(await userRow(user.systemUserId)).toEqual(before);

    await ageInvite(user.systemUserId, 0);
    expect((await accept(user.systemUserId)).status).toBe(201);
    const linked = await google.validateGoogleProfile(profile);
    expect(linked).toMatchObject({ googleId: profile.id });
  });

  it('refuses credentials set on the account before it was accepted', async () => {
    const user = await invite();
    const member = await joinedMember();
    const googleId = `g-${randomBytes(8).toString('hex')}`;
    const { password } = await userRow(member.systemUserId);
    await knex()('users')
      .where({ id: user.systemUserId })
      .update({ password, googleId });

    expect((await signin(user.email)).status).toBe(401);
    await expect(
      app
        .get(AuthGoogleSigninService)
        .validateGoogleProfile(googleProfile(user.email, googleId)),
    ).rejects.toMatchObject({
      response: { errors: [{ type: 'INVITATION_PENDING' }] },
    });
    // Every other way in, passkeys included, ends in this call.
    const row = await SystemUser.query(knex()).findById(user.systemUserId);
    await expect(
      app.get(AuthSigninService).issueSigninResponse(row),
    ).rejects.toMatchObject({ status: 401 });
  });

  it('moves a Google id from an unaccepted invitation to the real account', async () => {
    const member = await joinedMember();
    const profile = googleProfile(member.email);
    const invitedId = await inviteElsewhere(member.email);
    await knex()('users')
      .where({ id: invitedId })
      .update({ googleId: profile.id });
    const google = app.get(AuthGoogleSigninService);

    for (let i = 0; i < 2; i++) {
      const user = await google.validateGoogleProfile(profile);
      expect(user).toMatchObject({
        id: member.systemUserId,
        googleId: profile.id,
      });
    }
    expect(await userRow(invitedId)).toMatchObject({
      googleId: null,
      inviteAcceptedAt: null,
    });
    // The invitation itself still stands.
    expect(await inviteOf(invitedId)).toBeDefined();
  });

  it('leaves the Google link of an invitation when linking the account fails', async () => {
    const member = await joinedMember();
    const profile = googleProfile(member.email);
    const invitedId = await inviteElsewhere(member.email);
    await knex()('users')
      .where({ id: invitedId })
      .update({ googleId: profile.id });
    // The second write fails, after the first one cleared the link.
    const secondWrite = jest
      .spyOn(SystemUser.QueryBuilder.prototype, 'patchAndFetchById')
      .mockImplementation(() => {
        throw new Error('second write failed');
      });
    try {
      await expect(
        app.get(AuthGoogleSigninService).validateGoogleProfile(profile),
      ).rejects.toThrow('second write failed');
    } finally {
      secondWrite.mockRestore();
    }
    expect(await userRow(invitedId)).toMatchObject({ googleId: profile.id });
    expect(await userRow(member.systemUserId)).toMatchObject({
      googleId: null,
    });
  });

  it('refuses an API key held by an unaccepted invitation', async () => {
    const user = await invite();
    const { tenantId } = await userRow(user.systemUserId);
    const key = `bc_${randomBytes(24).toString('hex')}`;
    await knex()('api_keys').insert({
      keyHash: hashApiKey(key),
      keyPrefix: key.slice(0, 8),
      name: 'pending',
      userId: user.systemUserId,
      tenantId,
    });
    await expect(
      app.get(AuthApiKeyAuthorizeService).authorize(key),
    ).resolves.toBe(false);
  });
});

describe('Accounts in use are not taken for invitations (e2e)', () => {
  const expectResetWorks = async (email: string, userId: number) => {
    await requestReset(email).expect(201);
    const [reset] = await resetRows(email);
    expect(reset).toBeTruthy();
    const next = 'Another-long-pass-2';
    const res = await http()
      .post(`/auth/reset_password/${reset.token}`)
      .send({ password: next });
    expect([200, 201]).toContain(res.status);
    const session = await signin(email, next).expect(201);
    expect(session.body.user_id).toBe(userId);
  };

  it.each(['invited elsewhere later', 'invited elsewhere first'])(
    'a member of one company, %s',
    async (order) => {
      const email = newEmail();
      const first = order.endsWith('first');
      const early = first ? await inviteElsewhere(email) : 0;
      const user = await invite(email);
      expect((await accept(user.systemUserId)).status).toBe(201);
      const pendingId = early || (await inviteElsewhere(email));
      const pending = await userRow(pendingId);

      await signin(email).expect(201);
      await expectResetWorks(email, user.systemUserId);
      const linked = await app
        .get(AuthGoogleSigninService)
        .validateGoogleProfile(googleProfile(email));
      expect(linked.id).toBe(user.systemUserId);
      if (first) {
        // Both companies invited the same new person: one account.
        expect(pendingId).toBe(user.systemUserId);
      } else {
        expect(await userRow(pendingId)).toEqual(pending);
      }
    },
  );

  it('an older member without an accept date', async () => {
    const user = await joinedMember();
    await knex()('users')
      .where({ id: user.systemUserId })
      .update({ inviteAcceptedAt: null });
    await signin(user.email).expect(201);
    await expectResetWorks(user.email, user.systemUserId);
  });

  it('an older account without a company or accept date that has a password', async () => {
    const user = await joinedMember();
    await knex()('user_tenants').where({ userId: user.systemUserId }).delete();
    await knex()('users')
      .where({ id: user.systemUserId })
      .update({ inviteAcceptedAt: null });
    await requestReset(user.email).expect(201);
    expect(await resetRows(user.email)).toHaveLength(1);
  });

  it('accounts from sign-up and Google sign-up', async () => {
    const email = newEmail();
    await http()
      .post('/auth/signup')
      .send({ firstName: 'A', lastName: 'B', email, password: PASSWORD })
      .expect(201);
    const { id } = await knex()('users').where({ email }).first();
    await expectResetWorks(email, id);

    const profile = googleProfile(newEmail());
    const google = app.get(AuthGoogleSigninService);
    const created = await app
      .get(ClsService)
      .run(() => google.validateGoogleProfile(profile));
    expect((await google.validateGoogleProfile(profile)).id).toBe(created.id);
    await requestReset(created.email).expect(201);
    expect(await resetRows(created.email)).toHaveLength(1);
  });
});

describe('Background work never runs as an unaccepted invitation (e2e)', () => {
  it('skips the invited user when picking a user of the company', async () => {
    const email = newEmail();
    const invitedId = await inviteElsewhere(email);
    const { tenantId } = await userRow(invitedId);
    const tenant = await TenantModel.query(knex()).findById(tenantId);

    const settlement = await app.resolve(PaymentSettlementService);
    await expect(
      app.get(ClsService).run(() => settlement.actAsOrganizationOwner(tenant)),
    ).rejects.toThrow('no active user');
    const found = await SystemUser.query(knex())
      .where({ tenantId })
      .modify('active')
      .modify(withoutPendingInvites);
    expect(found).toHaveLength(0);
  });
});
