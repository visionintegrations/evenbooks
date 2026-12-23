import request = require('supertest');
import { faker } from '@faker-js/faker';
import { randomBytes } from 'crypto';
import { Knex } from 'knex';
import { ClsService } from 'nestjs-cls';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';
import { allow } from './_utils/restricted-user';
import { SystemKnexConnection } from '../src/modules/System/SystemDB/SystemDB.constants';
import { AuthGoogleSigninService } from '../src/modules/Auth/commands/AuthGoogleSignin.service';
import { SyncTenantUserMutateSubscriber } from '../src/modules/UsersModule/subscribers/SyncTenantUserSaved.subscriber';

/**
 * Evenbooks: what proves that the owner of a login reads its email, and what
 * takes that back (`users.email_proven_at`).
 */
const PASSWORD = 'Email-proof-pass-1';
const http = () => request(app.getHttpServer());
const knex = () => app.get<Knex>(SystemKnexConnection);
const newEmail = () =>
  `proof-${faker.string.alphanumeric(12).toLowerCase()}@example.com`;
const owner = (req: request.Test) =>
  req
    .set('Authorization', AuthorizationHeader)
    .set('organization-id', orgainzationId);
const loginOf = (id: number) => knex()('users').where({ id }).first();
const set = (id: number, values: object) =>
  knex()('users').where({ id }).update(values);

let roleId: number;
beforeAll(async () => {
  const res = await owner(http().post('/roles')).send({
    roleName: `Proof ${faker.string.alphanumeric(8)}`,
    roleDescription: 'e2e: email proof',
    permissions: allow('Item', ['View']),
  });
  expect(res.status).toBe(201);
  roleId = Number(res.body.data?.id ?? res.body.id);
});

const member = async () => {
  const email = newEmail();
  await owner(http().patch('/invite')).send({ email, roleId }).expect(200);
  const { token } = await knex()('user_invites').where({ email }).first();
  await http()
    .post(`/invite/accept/${token}`)
    .send({ firstName: 'New', lastName: 'Person', password: PASSWORD })
    .expect(201);
  const { id } = await knex()('users').where({ email }).first();
  return { id: Number(id), email };
};
const unproven = async (values: object = {}) => {
  const person = await member();
  await set(person.id, { emailProvenAt: null, ...values });
  return person;
};
const addAuthenticator = (userId: number) =>
  knex()('users_two_factor').insert({
    userId,
    secret: 'not-a-real-secret',
    enabledAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
const addPasskey = (userId: number) =>
  knex()('users_webauthn_credentials').insert({
    userId,
    name: 'Key',
    credentialId: randomBytes(16).toString('hex'),
    publicKey: 'not-a-real-key',
    counter: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
const isProven = async (id: number) => !!(await loginOf(id)).emailProvenAt;

const confirm = (email: string, token: string) =>
  http().post('/auth/signup/verify').send({ email, token });
const resetPassword = async (email: string) => {
  const token = randomBytes(32).toString('hex');
  await knex()('password_resets').insert({
    email,
    token,
    createdAt: new Date(),
  });
  await http()
    .post(`/auth/reset_password/${token}`)
    .send({ password: `${PASSWORD}-new` })
    .expect(201);
};
const google = (email: string, id: string) =>
  app.get(AuthGoogleSigninService).validateGoogleProfile({
    id,
    emails: [{ value: email, verified: true }],
    name: { givenName: 'New', familyName: 'Person' },
  } as any);
const googleId = () => `g-${randomBytes(8).toString('hex')}`;

describe('Proof of a login email (e2e)', () => {
  it('is given by an accepted invitation', async () => {
    const { id } = await member();
    expect(await isProven(id)).toBe(true);
  });

  it('is not given by the confirmation link, which works once', async () => {
    const verifyToken = randomBytes(64).toString('hex');
    const { id, email } = await unproven({ verifyToken, verified: false });

    expect((await confirm(email, 'wrong')).status).toBe(400);
    expect(await isProven(id)).toBe(false);
    expect((await confirm(email, verifyToken)).status).toBeLessThan(300);
    expect(await loginOf(id)).toMatchObject({ verified: 1, verifyToken: '' });
    expect(await isProven(id)).toBe(false);
    expect((await confirm(email, verifyToken)).status).toBe(400);
  });

  it('is not given by a blank confirmation token', async () => {
    const { id, email } = await unproven({ verifyToken: '' });
    expect((await confirm(email, ' ')).status).toBe(400);
    expect(await isProven(id)).toBe(false);
  });

  it('is given by a password reset only when no other way in is left', async () => {
    const plain = await unproven();
    await resetPassword(plain.email);
    expect(await isProven(plain.id)).toBe(true);

    const withGoogle = await unproven({ googleId: googleId() });
    await resetPassword(withGoogle.email);
    expect(await isProven(withGoogle.id)).toBe(false);

    const withPasskey = await unproven();
    await addPasskey(withPasskey.id);
    await resetPassword(withPasskey.email);
    expect(await isProven(withPasskey.id)).toBe(false);

    const withApp = await unproven();
    await addAuthenticator(withApp.id);
    await resetPassword(withApp.email);
    expect(await isProven(withApp.id)).toBe(false);
  });

  it('is given by a linked Google account only when there is no password', async () => {
    const link = googleId();
    const { id, email } = await unproven({ googleId: link });
    await google(email, link);
    expect(await isProven(id)).toBe(false);

    await set(id, { password: null });
    // Another email at Google says nothing about this one.
    await google(newEmail(), link);
    expect(await isProven(id)).toBe(false);
    expect((await google(email, link)).emailProvenAt).toBeTruthy();
    expect(await isProven(id)).toBe(true);
  });

  it('is given by linking a Google account, which becomes the only way in', async () => {
    const { id, email } = await unproven();
    const link = googleId();
    expect((await google(email, link)).id).toBe(id);
    expect(await loginOf(id)).toMatchObject({
      googleId: link,
      password: null,
      emailProvenAt: expect.anything(),
      tokensValidAfter: expect.anything(),
    });

    // A login that has the proof already keeps its password.
    const known = await member();
    await google(known.email, googleId());
    expect((await loginOf(known.id)).password).toBeTruthy();
  });

  it.each([
    ['an authenticator app', addAuthenticator],
    ['a passkey', addPasskey],
  ])('is not given by linking a login with %s', async (_name, add) => {
    const { id, email } = await unproven();
    await add(id);
    const before = await loginOf(id);
    await expect(google(email, googleId())).rejects.toMatchObject({
      status: 401,
    });
    expect(await loginOf(id)).toEqual(before);
  });

  it('ends when the email changes, and an open confirmation link with it', async () => {
    const { id, email } = await member();
    const verifyToken = randomBytes(64).toString('hex');
    await set(id, { verifyToken });
    // The app refuses a new email for somebody who joined, so this goes to the
    // code that would save it.
    const cls = app.get(ClsService);
    const old = { systemUserId: id, firstName: 'New', lastName: 'Name', email };
    const edit = (values: object) =>
      cls.runWith({ organizationId: orgainzationId } as any, async () => {
        await cls.resolveProxyProviders();
        await app
          .get(SyncTenantUserMutateSubscriber, { strict: false })
          .syncSystemUserOnceEdited({
            tenantUser: { ...old, ...values },
            oldTenantUser: old,
          } as any);
      });

    await edit({ firstName: 'Other' });
    expect(await loginOf(id)).toMatchObject({
      firstName: 'Other',
      verifyToken,
    });
    expect(await isProven(id)).toBe(true);

    const changed = newEmail();
    await edit({ email: changed });
    const login = await loginOf(id);
    expect(login).toMatchObject({ email: changed, emailProvenAt: null });
    expect(login.verifyToken).toMatch(/^[0-9a-f]{128}$/);
    expect(login.verifyToken).not.toBe(verifyToken);
    expect((await confirm(changed, verifyToken)).status).toBe(400);
  });
});
