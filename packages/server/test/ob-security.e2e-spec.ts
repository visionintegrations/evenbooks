import request = require('supertest');
import { createHash } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Knex } from 'knex';
import { AppModule } from '../src/modules/App/App.module';
import { GoogleAuthGuard } from '../src/modules/Auth/guards/Google.guard';
import { SystemUser } from '../src/modules/System/models/SystemUser';
import { TenantModel } from '../src/modules/System/models/TenantModel';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { TwoFactorService } from '../src/modules/Auth/two-factor/TwoFactor.service';
import { TwoFactorPolicyService } from '../src/modules/Auth/two-factor/TwoFactorPolicy.service';
import { generateTotpCode } from '../src/modules/Auth/two-factor/totp';
import { ObAuthEvent } from '../src/modules/ob/Security/models/ObAuthEvent.model';
import { TwoFactorChallengeService } from '../src/modules/Auth/two-factor/TwoFactorChallenge.service';
import { revokeUserTokens } from '../src/modules/ob/Security/tokenRevocation';
import { UsersTwoFactorDisableCommand } from '../src/modules/CLI/commands/UsersTwoFactorDisable.command';

/**
 * Evenbooks M8a: two-step sign-in on every sign-in path, session revocation,
 * admin reset and auth events. See docs/evenbooks/design/m8-security-mfa.md.
 *
 * The Google OAuth round trip is replaced by a guard that signs in the user
 * named in the `x-test-user-id` header, so the callback logic itself runs.
 */
let app: INestApplication;

const fakeGoogleGuard = {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const id = Number(req.headers['x-test-user-id']);
    const users = app.get<typeof SystemUser>(SystemUser.name);
    req.user = await users.query().findById(id);
    return true;
  },
};

const PASSWORD = 'M8a-test-password-1';
// The shared e2e user (see init-app-test.ts): an administrator of a built company.
const ADMIN_EMAIL = 'kk@kk.com';
const ADMIN_PASSWORD = '1231231230';

const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

const signup = async (prefix: string) => {
  const email = uniqueEmail(prefix);
  const res = await http()
    .post('/auth/signup')
    .send({ firstName: 'Test', lastName: 'User', email, password: PASSWORD })
    .expect(201);
  expect(res.body.access_token).toBeUndefined();
  return {
    email,
    userId: Number(res.body.user_id),
    tenantId: Number(res.body.tenant_id),
    organizationId: String(res.body.organization_id),
  };
};

const signin = (email: string, password = PASSWORD) =>
  http().post('/auth/signin').send({ email, password });

const enableTotp = async (userId: number) => {
  const twoFactor = app.get(TwoFactorService);
  const { secret } = await twoFactor.startSetup(userId);
  const recoveryCodes = await twoFactor.confirmSetup(
    userId,
    generateTotpCode(secret),
  );
  return { secret, recoveryCodes };
};

/**
 * A TOTP code for the next time step: valid now, and not yet used by the
 * setup that just consumed the current step's code.
 */
const nextCode = (secret: string) =>
  generateTotpCode(secret, Date.now() + 30 * 1000);

/** Starts a password sign-in that stops at the second step. */
const pendingChallenge = async (email: string, password = PASSWORD) => {
  const res = await signin(email, password).expect(201);
  expect(res.body.two_factor_required).toBe(true);
  return String(res.body.challenge_token);
};

const finishChallenge = (challengeToken: string, code: string) =>
  http()
    .post('/auth/signin/2fa')
    .send({ challenge_token: challengeToken, code });

/** The finish of a challenge from before the revocation is refused. */
const expectChallengeRefused = async (challengeToken: string, code: string) => {
  const res = await finishChallenge(challengeToken, code).expect(401);
  expect(res.body.access_token).toBeUndefined();
  expect(res.body.errors[0].type).toBe('TWO_FACTOR_CHALLENGE_INVALID');
};

/** The stored row of a sign-in challenge. */
const challengeRow = (challengeToken: string) =>
  app
    .get<Knex>(SystemKnexConnection)('auth_two_factor_challenges')
    .where(
      'tokenHash',
      createHash('sha256').update(challengeToken).digest('hex'),
    )
    .first();

/**
 * The revocation path itself ended the challenge (its expiry is now in the
 * past), not only the lookup check against tokens_valid_after.
 */
const expectChallengeEnded = async (challengeToken: string) => {
  const row = await challengeRow(challengeToken);
  expect(row).toBeTruthy();
  expect(row.consumedAt).toBeNull();
  expect(new Date(row.expiresAt).getTime()).toBeLessThan(Date.now());
};

/** A new sign-in after the revocation still works with a valid code. */
const expectFreshSignin = async (
  email: string,
  secret: string,
  password = PASSWORD,
) => {
  const challengeToken = await pendingChallenge(email, password);
  const res = await finishChallenge(challengeToken, nextCode(secret)).expect(
    201,
  );
  expect(res.body.access_token).toBeTruthy();
};

const setRequired = (
  tenantId: number,
  organizationId: string,
  required: boolean,
) =>
  app
    .get(TwoFactorPolicyService)
    .setRequired(tenantId, organizationId, required);

/** A session token for a user without two-step. */
const tokenFor = async (email: string, password = PASSWORD) => {
  const res = await signin(email, password).expect(201);
  expect(res.body.access_token).toBeTruthy();
  return {
    token: String(res.body.access_token),
    organizationId: String(res.body.organization_id),
  };
};

const fragmentOf = (location: string) =>
  new URLSearchParams(new URL(location).hash.replace(/^#/, ''));

const eventsOf = (userId: number) =>
  ObAuthEvent.query().where('userId', userId).orderBy('id');

beforeAll(async () => {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideGuard(GoogleAuthGuard)
    .useValue(fakeGoogleGuard)
    .compile();

  app = moduleFixture.createNestApplication();
  await app.init();
});

afterAll(async () => {
  await app.close();
});

describe('Two-step sign-in on every sign-in path (e2e)', () => {
  it('Google sign-in asks for the second step when two-step is on', async () => {
    const { userId } = await signup('m8a-google');
    await enableTotp(userId);

    const res = await http()
      .get('/auth/google/callback')
      .set('x-test-user-id', String(userId))
      .expect(302);

    const location = String(res.headers.location);
    expect(location).not.toMatch(/[?&#]token=/);
    expect(location).toContain('challenge_token=');

    const fragment = fragmentOf(location);
    expect(fragment.get('purpose')).toBe('verify');
    expect(fragment.get('methods')).toContain('totp');
  });

  it('Google sign-in without two-step puts the token in the fragment only', async () => {
    const { userId } = await signup('m8a-google-plain');

    const res = await http()
      .get('/auth/google/callback')
      .set('x-test-user-id', String(userId))
      .expect(302);

    const url = new URL(String(res.headers.location));
    expect(url.search).not.toContain('token=');
    const token = fragmentOf(url.toString()).get('token');
    expect(token).toBeTruthy();

    await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('password sign-in asks for the code, and a wrong code gets no token', async () => {
    const { email, userId } = await signup('m8a-password');
    const { secret } = await enableTotp(userId);

    const res = await signin(email).expect(201);
    expect(res.body.two_factor_required).toBe(true);
    expect(res.body.access_token).toBeUndefined();

    const current = generateTotpCode(secret);
    const wrong = await http()
      .post('/auth/signin/2fa')
      .send({
        challenge_token: res.body.challenge_token,
        code: current === '000000' ? '111111' : '000000',
      })
      .expect(401);
    expect(wrong.body.access_token).toBeUndefined();
  });

  it('a password reset does not skip the code at the next sign-in', async () => {
    const { email, userId } = await signup('m8a-reset');
    await enableTotp(userId);

    await http().post('/auth/send_reset_password').send({ email }).expect(201);
    const knex = app.get<Knex>(SystemKnexConnection);
    const reset = await knex('password_resets').where({ email }).first();

    await http()
      .post(`/auth/reset_password/${reset.token}`)
      .send({ password: 'M8a-new-password-2' })
      .expect(201);

    const res = await signin(email, 'M8a-new-password-2').expect(201);
    expect(res.body.two_factor_required).toBe(true);
    expect(res.body.access_token).toBeUndefined();
  });
});

describe('Session revocation (e2e)', () => {
  it('a token issued before a password reset is refused', async () => {
    const { email } = await signup('m8a-revoke-reset');
    const { token } = await tokenFor(email);
    await sleep(1100);

    await http().post('/auth/send_reset_password').send({ email }).expect(201);
    const knex = app.get<Knex>(SystemKnexConnection);
    const reset = await knex('password_resets').where({ email }).first();
    await http()
      .post(`/auth/reset_password/${reset.token}`)
      .send({ password: 'M8a-new-password-3' })
      .expect(201);

    const res = await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body.errors[0].type).toBe('SESSION_REVOKED');

    const fresh = await tokenFor(email, 'M8a-new-password-3');
    await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${fresh.token}`)
      .expect(200);
  });

  it('turning two-step off ends other sessions and returns a fresh token', async () => {
    const { email, userId } = await signup('m8a-revoke-disable');
    const { token } = await tokenFor(email);
    const { recoveryCodes } = await enableTotp(userId);
    await sleep(1100);

    const disabled = await http()
      .post('/auth/two-factor/disable')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: PASSWORD, recovery_code: recoveryCodes[0] })
      .expect(200);
    expect(disabled.body.access_token).toBeTruthy();

    const old = await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(old.body.errors[0].type).toBe('SESSION_REVOKED');

    await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${disabled.body.access_token}`)
      .expect(200);

    const types = (await eventsOf(userId)).map((event) => event.event);
    expect(types).toEqual(
      expect.arrayContaining(['mfa_enabled', 'mfa_disabled']),
    );
  });

  it('"sign out everywhere" ends the current session too', async () => {
    const { email, userId } = await signup('m8a-revoke-all');
    const { token } = await tokenFor(email);
    await sleep(1100);

    await http()
      .post('/ob/auth/sessions/revoke')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    const res = await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body.errors[0].type).toBe('SESSION_REVOKED');
    expect((await eventsOf(userId)).map((e) => e.event)).toContain(
      'sessions_revoked',
    );
  });
});

describe('Pending sign-in challenges end with the sessions (e2e)', () => {
  it('a challenge started before a password reset cannot be finished', async () => {
    const { email, userId } = await signup('m8c-challenge-reset');
    const { secret } = await enableTotp(userId);
    const challengeToken = await pendingChallenge(email);

    await http().post('/auth/send_reset_password').send({ email }).expect(201);
    const knex = app.get<Knex>(SystemKnexConnection);
    const reset = await knex('password_resets').where({ email }).first();
    await http()
      .post(`/auth/reset_password/${reset.token}`)
      .send({ password: 'M8c-new-password-1' })
      .expect(201);

    // The reset is audited and the token is consumed: it cannot be reused.
    expect((await eventsOf(userId)).map((e) => e.event)).toContain(
      'password_reset_completed',
    );
    expect(
      await knex('password_resets').where({ token: reset.token }).first(),
    ).toBeUndefined();
    const reuse = await http()
      .post(`/auth/reset_password/${reset.token}`)
      .send({ password: 'M8c-new-password-2' });
    expect(reuse.status).toBeGreaterThanOrEqual(400);
    expect(reuse.status).toBeLessThan(500);
    expect(JSON.stringify(reuse.body)).toContain('TOKEN_INVALID');

    await expectChallengeEnded(challengeToken);
    await expectChallengeRefused(challengeToken, nextCode(secret));
    await expectFreshSignin(email, secret, 'M8c-new-password-1');
  });

  it('a challenge started before "sign out everywhere" cannot be finished', async () => {
    const { email, userId } = await signup('m8c-challenge-revoke');
    const { token } = await tokenFor(email);
    const { secret } = await enableTotp(userId);
    const challengeToken = await pendingChallenge(email);

    await http()
      .post('/ob/auth/sessions/revoke')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await expectChallengeEnded(challengeToken);
    await expectChallengeRefused(challengeToken, nextCode(secret));
    await expectFreshSignin(email, secret);
  });

  it('a challenge started before two-step was turned off cannot be finished after it is turned on again', async () => {
    const { email, userId } = await signup('m8c-challenge-disable');
    const { token } = await tokenFor(email);
    const { recoveryCodes } = await enableTotp(userId);
    const challengeToken = await pendingChallenge(email);

    await http()
      .post('/auth/two-factor/disable')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: PASSWORD, recovery_code: recoveryCodes[0] })
      .expect(200);
    await expectChallengeEnded(challengeToken);
    const { secret } = await enableTotp(userId);

    await expectChallengeRefused(challengeToken, nextCode(secret));
    await expectFreshSignin(email, secret);
  });

  it('a challenge issued before the revocation time is refused even if it was left in place', async () => {
    const { email, userId } = await signup('m8c-challenge-time');
    const { secret } = await enableTotp(userId);
    const challengeToken = await pendingChallenge(email);
    // Challenge times are stored in whole seconds.
    await sleep(1100);

    // Revoke without going through a revocation path, as a path that forgot
    // to clear the pending challenges would.
    await app
      .get<typeof SystemUser>(SystemUser.name)
      .query()
      .patch({ tokensValidAfter: new Date() })
      .where('id', userId);

    await expectChallengeRefused(challengeToken, nextCode(secret));
    await expectFreshSignin(email, secret);
  });
});

describe('Two-step turned off by the operator command (e2e)', () => {
  it('users:two-factor:disable ends the sessions and the pending challenges', async () => {
    const { email, userId } = await signup('m8c-challenge-cli');
    const { token } = await tokenFor(email);
    await enableTotp(userId);
    const challengeToken = await pendingChallenge(email);
    await sleep(1100);

    const command = new UsersTwoFactorDisableCommand(app.get(ConfigService));
    const success = jest
      .spyOn(command as any, 'success')
      .mockImplementation(() => undefined);
    const exit = jest
      .spyOn(command as any, 'exit')
      .mockImplementation((error) => {
        throw error instanceof Error ? error : new Error(String(error));
      });
    await command.run([], { email });

    expect(exit).not.toHaveBeenCalled();
    expect(success).toHaveBeenCalledWith(
      `Two-factor authentication turned off for ${email}.`,
    );
    await expectChallengeEnded(challengeToken);
    const old = await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(old.body.errors[0].type).toBe('SESSION_REVOKED');
    // Two-step is off: the password alone signs in again.
    await tokenFor(email);
  });
});

describe('Finishing a challenge that ended meanwhile (e2e)', () => {
  it('consume refuses a challenge that expired after it was looked up', async () => {
    const { userId } = await signup('m8c-consume-expired');
    const challenges = app.get(TwoFactorChallengeService);
    const { token } = await challenges.issue(userId, 'verify');
    const challenge = await challenges.find(token, 'verify');
    expect(challenge).toBeTruthy();
    expect(await challenges.registerAttempt(challenge!)).toBe(true);

    // A revocation lands between the code check and the finish.
    await app
      .get<Knex>(SystemKnexConnection)('auth_two_factor_challenges')
      .where('id', challenge!.id)
      .update({ expiresAt: new Date(Date.now() - 1000) });

    expect(await challenges.consume(challenge!)).toBe(false);
    const row = await challengeRow(token);
    expect(row.consumedAt).toBeNull();
  });
});

describe('Two-step in a company: required setting, admin reset, events (e2e)', () => {
  let admin: { token: string; organizationId: string };
  let adminTenant: TenantModel;
  let adminUserId: number;

  const asAdmin = (req: request.Test) =>
    req
      .set('Authorization', `Bearer ${admin.token}`)
      .set('organization-id', admin.organizationId);

  /** Invites a new member into the admin's company and accepts the invite. */
  const inviteMember = async (prefix: string, roleId = 1) => {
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
    return { email, userId: user.id };
  };

  beforeAll(async () => {
    admin = await tokenFor(ADMIN_EMAIL, ADMIN_PASSWORD);
    adminTenant = await TenantModel.query().findOne({
      organizationId: admin.organizationId,
    });
    adminUserId = (
      await app
        .get<typeof SystemUser>(SystemUser.name)
        .query()
        .findOne({ email: ADMIN_EMAIL })
    ).id;
  });

  afterAll(async () => {
    if (adminTenant) {
      await setRequired(adminTenant.id, admin.organizationId, false);
    }
  });

  it('an invited member signs in to the second step when the company requires it', async () => {
    const member = await inviteMember('m8a-invitee');
    await setRequired(adminTenant.id, admin.organizationId, true);
    try {
      const res = await signin(member.email).expect(201);
      expect(res.body.two_factor_setup_required).toBe(true);
      expect(res.body.access_token).toBeUndefined();
    } finally {
      await setRequired(adminTenant.id, admin.organizationId, false);
    }
  });

  it('Google sign-in asks for setup when the company requires two-step', async () => {
    const member = await inviteMember('m8a-google-setup');
    await setRequired(adminTenant.id, admin.organizationId, true);
    try {
      const res = await http()
        .get('/auth/google/callback')
        .set('x-test-user-id', String(member.userId))
        .expect(302);

      const location = String(res.headers.location);
      expect(location).not.toMatch(/[?&#]token=/);
      expect(fragmentOf(location).get('purpose')).toBe('setup');
    } finally {
      await setRequired(adminTenant.id, admin.organizationId, false);
    }
  });

  it('turning two-step off is refused while the company requires it', async () => {
    const member = await inviteMember('m8a-disable-required');
    const { token } = await tokenFor(member.email);
    const { recoveryCodes } = await enableTotp(member.userId);
    await setRequired(adminTenant.id, admin.organizationId, true);
    try {
      const refused = await http()
        .post('/auth/two-factor/disable')
        .set('Authorization', `Bearer ${token}`)
        .send({ password: PASSWORD, recovery_code: recoveryCodes[0] })
        .expect(400);
      expect(refused.body.errors[0].type).toBe(
        'TWO_FACTOR_REQUIRED_BY_ORGANIZATION',
      );
    } finally {
      await setRequired(adminTenant.id, admin.organizationId, false);
    }
    await http()
      .post('/auth/two-factor/disable')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: PASSWORD, recovery_code: recoveryCodes[1] })
      .expect(200);
  });

  it('resets a member after the admin re-enters the password', async () => {
    const member = await inviteMember('m8a-reset-member');
    const { token: memberToken } = await tokenFor(member.email);
    await enableTotp(member.userId);
    await sleep(1100);

    const wrong = await asAdmin(
      http().post(`/ob/users/${member.userId}/two-factor/reset`),
    )
      .send({ password: 'not-the-password' })
      .expect(401);
    expect(wrong.body.errors[0].type).toBe('REAUTH_FAILED');

    const res = await asAdmin(
      http().post(`/ob/users/${member.userId}/two-factor/reset`),
    )
      .send({ password: ADMIN_PASSWORD })
      .expect(200);
    expect(res.body.reset).toBe(true);
    expect(await app.get(TwoFactorService).isEnabled(member.userId)).toBe(
      false,
    );

    const old = await http()
      .get('/auth/two-factor')
      .set('Authorization', `Bearer ${memberToken}`)
      .expect(401);
    expect(old.body.errors[0].type).toBe('SESSION_REVOKED');

    const events = await eventsOf(member.userId);
    const reset = events.find((e) => e.event === 'mfa_reset_by_admin');
    expect(reset?.actorUserId).toBe(adminUserId);
    expect(reset?.tenantId).toBe(adminTenant.id);

    const list = await asAdmin(http().get('/ob/users/security')).expect(200);
    const row = list.body.users.find((u) => u.user_id === member.userId);
    expect(row.two_factor_enabled).toBe(false);

    const feed = await asAdmin(
      http().get(`/ob/security/events?user_id=${member.userId}`),
    ).expect(200);
    expect(feed.body.events.map((e) => e.event)).toContain(
      'mfa_reset_by_admin',
    );
  });

  it('a member challenge started before an admin reset cannot be finished', async () => {
    const member = await inviteMember('m8c-challenge-admin');
    await enableTotp(member.userId);
    const challengeToken = await pendingChallenge(member.email);

    await asAdmin(http().post(`/ob/users/${member.userId}/two-factor/reset`))
      .send({ password: ADMIN_PASSWORD })
      .expect(200);
    // The admin reset ends the member's pending challenges; the rows stay so
    // their failed attempts keep counting toward the lockout.
    await expectChallengeEnded(challengeToken);
    const { secret } = await enableTotp(member.userId);

    await expectChallengeRefused(challengeToken, nextCode(secret));
    await expectFreshSignin(member.email, secret);
  });

  it('refuses to reset the admin themselves', async () => {
    const res = await asAdmin(
      http().post(`/ob/users/${adminUserId}/two-factor/reset`),
    )
      .send({ password: ADMIN_PASSWORD })
      .expect(400);
    expect(res.body.errors[0].type).toBe('TWO_FACTOR_RESET_SELF');
  });

  it('refuses a non-owner administrator resetting the company owner', async () => {
    const member = await inviteMember('m8a-admin-member');
    const { token } = await tokenFor(member.email);
    const res = await http()
      .post(`/ob/users/${adminUserId}/two-factor/reset`)
      .set('Authorization', `Bearer ${token}`)
      .set('organization-id', admin.organizationId)
      .send({ password: PASSWORD })
      .expect(403);
    expect(res.body.errors[0].type).toBe('TWO_FACTOR_RESET_NOT_ALLOWED');
  });

  it('refuses to reset a member who belongs to a company the admin does not run', async () => {
    const member = await inviteMember('m8a-two-companies');
    await enableTotp(member.userId);
    const other = await signup('m8a-other-owner');
    const knex = app.get<Knex>(SystemKnexConnection);
    await knex('user_tenants').insert({
      userId: member.userId,
      tenantId: other.tenantId,
      role: 'member',
    });

    const res = await asAdmin(
      http().post(`/ob/users/${member.userId}/two-factor/reset`),
    )
      .send({ password: ADMIN_PASSWORD })
      .expect(403);
    expect(res.body.errors[0].type).toBe('TWO_FACTOR_RESET_OTHER_COMPANY');
    expect(await app.get(TwoFactorService).isEnabled(member.userId)).toBe(true);
  });

  it('answers 404 for a user outside the company', async () => {
    const outsider = await signup('m8a-outsider');
    const res = await asAdmin(
      http().post(`/ob/users/${outsider.userId}/two-factor/reset`),
    )
      .send({ password: ADMIN_PASSWORD })
      .expect(404);
    expect(res.body.errors[0].type).toBe('USER_NOT_FOUND');
  });

  it('refuses the security lists to a member without manage all', async () => {
    // Role 2 is the seeded staff role, without `manage all`.
    const staff = await inviteMember('m8a-staff', 2);
    const { token } = await tokenFor(staff.email);
    const asStaff = (req: request.Test) =>
      req
        .set('Authorization', `Bearer ${token}`)
        .set('organization-id', admin.organizationId);

    await asStaff(http().get('/ob/security/events')).expect(403);
    await asStaff(http().get('/ob/users/security')).expect(403);
  });

  it("lists only this company's events, never another company's or untagged ones", async () => {
    const member = await inviteMember('m8a-tenant-scope');
    const other = await signup('m8a-company-b');
    const knex = app.get<Knex>(SystemKnexConnection);
    await knex('user_tenants').insert({
      userId: member.userId,
      tenantId: other.tenantId,
      role: 'member',
    });
    const now = new Date();
    const rows = [
      {
        event: 'signin_succeeded',
        userId: member.userId,
        tenantId: other.tenantId,
        detail: JSON.stringify({ method: 'password', mfa: false }),
        createdAt: now,
      },
      {
        event: 'mfa_enabled',
        userId: member.userId,
        tenantId: null,
        createdAt: now,
      },
      {
        event: 'signin_succeeded',
        userId: other.userId,
        tenantId: other.tenantId,
        createdAt: now,
      },
    ];
    for (const row of rows) {
      await ObAuthEvent.query().insert(row as any);
    }

    const own = await asAdmin(
      http().get(`/ob/security/events?user_id=${member.userId}`),
    ).expect(200);
    expect(own.body.events).toEqual([]);

    const all = await asAdmin(
      http().get('/ob/security/events?page_size=100'),
    ).expect(200);
    expect(all.body.events.length).toBeGreaterThan(0);
    for (const event of all.body.events) {
      expect(event.tenant_id).toBe(adminTenant.id);
    }
    expect(all.body.events.map((e) => e.user_id)).not.toContain(other.userId);

    // A sign-in to company B is not this company's last sign-in.
    const list = await asAdmin(http().get('/ob/users/security')).expect(200);
    const row = list.body.users.find((u) => u.user_id === member.userId);
    expect(row.last_sign_in_at).toBeNull();

    // Company B's admin header with company A's session is refused.
    await http()
      .get('/ob/security/events')
      .set('Authorization', `Bearer ${admin.token}`)
      .set('organization-id', other.organizationId)
      .expect((res) => expect([401, 403]).toContain(res.status));
  });

  it('records sign-in events without codes or secrets', async () => {
    const { email, userId } = await signup('m8a-events');
    const { secret } = await enableTotp(userId);

    await signin(email, 'wrong-password-123').expect(401);
    const challenge = await signin(email).expect(201);
    const current = generateTotpCode(secret);
    await http()
      .post('/auth/signin/2fa')
      .send({
        challenge_token: challenge.body.challenge_token,
        code: current === '000000' ? '111111' : '000000',
      })
      .expect(401);

    const events = await eventsOf(userId);
    const types = events.map((e) => e.event);
    expect(types).toEqual(
      expect.arrayContaining([
        'mfa_enabled',
        'signin_failed',
        'mfa_challenge_failed',
      ]),
    );
    const dump = JSON.stringify(events);
    expect(dump).not.toContain(secret);
    expect(dump).not.toContain(String(challenge.body.challenge_token));
    expect(dump).not.toContain(PASSWORD);

    // An unknown email is recorded by its hash only.
    const unknown = uniqueEmail('m8a-unknown');
    await signin(unknown).expect(401);
    const anonymous = await ObAuthEvent.query()
      .whereNull('userId')
      .where('event', 'signin_failed')
      .orderBy('id', 'desc')
      .first();
    expect(anonymous.detail).toContain('email_hash');
    expect(anonymous.detail).not.toContain(unknown);
  });
});

describe('A request still running when the access of its login is reset (e2e)', () => {
  /**
   * Sends the request while a reset holds the login, so that it still reads the
   * login as it was, and lets the reset finish before the request does.
   */
  const whileReset = async (
    userId: number,
    send: () => request.Test,
  ): Promise<request.Response> => {
    const users = app.get<typeof SystemUser>(SystemUser.name);
    let answer: Promise<request.Response>;

    await users.transaction(async (trx) => {
      await users.query(trx).findById(userId).forUpdate();
      await revokeUserTokens(users, userId, trx);
      answer = send().then((res) => res);
      await sleep(1500);
    });
    return answer;
  };

  const expectSessionEnded = (res: request.Response) => {
    expect(res.status).toBe(401);
    expect(res.body.errors[0].type).toBe('SESSION_REVOKED');
    expect(res.body.access_token).toBeUndefined();
    expect(res.body.challenge_token).toBeUndefined();
  };

  const sessionOf = async (email: string) =>
    `Bearer ${(await signin(email).expect(201)).body.access_token}`;

  const sessionWithTotp = async (email: string, userId: number) => {
    const { secret, recoveryCodes } = await enableTotp(userId);
    const token = await pendingChallenge(email);
    const res = await http()
      .post('/auth/signin/2fa')
      .send({ challenge_token: token, recovery_code: recoveryCodes[0] })
      .expect(201);
    return { secret, session: `Bearer ${res.body.access_token}` };
  };

  it('gets no token from a password sign-in', async () => {
    const { email, userId } = await signup('m8a-race-signin');

    expectSessionEnded(await whileReset(userId, () => signin(email)));
    await signin(email).expect(201);
  });

  it('gets no token from a Google sign-in', async () => {
    const { userId } = await signup('m8a-race-google');

    const res = await whileReset(userId, () =>
      http()
        .get('/auth/google/callback')
        .set('x-test-user-id', String(userId))
        .redirects(0),
    );
    expect(res.headers.location ?? '').not.toContain('token');
    expect(res.status).toBe(401);
  });

  it('gets no challenge for the second step', async () => {
    const { email, userId } = await signup('m8a-race-challenge');
    const { secret } = await enableTotp(userId);

    expectSessionEnded(await whileReset(userId, () => signin(email)));
    await expectFreshSignin(email, secret);
  });

  it('gets no token from the second step', async () => {
    const { email, userId } = await signup('m8a-race-second-step');
    const { secret } = await enableTotp(userId);
    const token = await pendingChallenge(email);

    const res = await whileReset(userId, () =>
      finishChallenge(token, nextCode(secret)),
    );
    expect(res.status).toBe(401);
    expect(res.body.access_token).toBeUndefined();
  });

  it('does not turn two-step on', async () => {
    const { email, userId } = await signup('m8a-race-enable');
    const session = await sessionOf(email);
    const { secret } = await app.get(TwoFactorService).startSetup(userId);

    expectSessionEnded(
      await whileReset(userId, () =>
        http()
          .post('/auth/two-factor/setup/confirm')
          .set('Authorization', session)
          .send({ code: generateTotpCode(secret) }),
      ),
    );
    await expect(app.get(TwoFactorService).isEnabled(userId)).resolves.toBe(
      false,
    );
  });

  it('does not turn two-step off, and gets no token', async () => {
    const { email, userId } = await signup('m8a-race-disable');
    const { secret, session } = await sessionWithTotp(email, userId);

    expectSessionEnded(
      await whileReset(userId, () =>
        http()
          .post('/auth/two-factor/disable')
          .set('Authorization', session)
          .send({ password: PASSWORD, code: nextCode(secret) }),
      ),
    );
    await expect(app.get(TwoFactorService).isEnabled(userId)).resolves.toBe(
      true,
    );
  });

  it('gets no new recovery codes', async () => {
    const { email, userId } = await signup('m8a-race-codes');
    const { secret, session } = await sessionWithTotp(email, userId);

    const res = await whileReset(userId, () =>
      http()
        .post('/auth/two-factor/recovery-codes')
        .set('Authorization', session)
        .send({ password: PASSWORD, code: nextCode(secret) }),
    );
    expectSessionEnded(res);
    // Nine of the ten are left, as before.
    await expect(
      app.get(TwoFactorService).getRecoveryCodesRemaining(userId),
    ).resolves.toBe(9);
  });

  it('creates no API key', async () => {
    const { body } = await signin(ADMIN_EMAIL, ADMIN_PASSWORD).expect(201);
    const name = uniqueEmail('m8a-race-key');
    const generate = (token: string) =>
      http()
        .post('/api-keys/generate')
        .set('Authorization', `Bearer ${token}`)
        .set('organization-id', body.organization_id)
        .send({ name });

    expectSessionEnded(
      await whileReset(Number(body.user_id), () => generate(body.access_token)),
    );
    const keys = await app
      .get<Knex>(SystemKnexConnection)('api_keys')
      .where({ name });
    expect(keys).toHaveLength(0);

    const again = await signin(ADMIN_EMAIL, ADMIN_PASSWORD).expect(201);
    await generate(again.body.access_token).expect(201);
  });
});
