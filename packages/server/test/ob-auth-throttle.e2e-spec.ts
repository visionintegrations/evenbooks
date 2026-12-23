import request = require('supertest');
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getOptionsToken } from '@nestjs/throttler';
import { AppModule } from '../src/modules/App/App.module';
import { getAppThrottlers } from '../src/modules/App/AppThrottle.throttlers';

/**
 * Evenbooks M8c: the routes that re-check a password or a second-step code
 * of a signed-in user are on the stricter "auth" rate limit, like sign-in.
 *
 * Tests normally run with the limits switched off; this file sets a small
 * "auth" limit so the limit itself can be seen.
 */
const AUTH_LIMIT = 3;

let app: INestApplication;

// The shared e2e user (see init-app-test.ts): the owner of a built company.
const ADMIN_EMAIL = 'kk@kk.com';
const ADMIN_PASSWORD = '1231231230';
const PASSWORD = 'M8c-test-password-1';

const http = () => request(app.getHttpServer());
const uniqueEmail = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

/** Sends the request AUTH_LIMIT times without a 429, then expects a 429. */
const expectAuthLimit = async (send: () => request.Test) => {
  for (let i = 0; i < AUTH_LIMIT; i += 1) {
    const res = await send();
    expect(res.status).not.toBe(429);
  }
  await send().expect(429);
};

beforeAll(async () => {
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(getOptionsToken())
    .useValue({
      throttlers: getAppThrottlers({
        globalTtl: 60000,
        globalLimit: 1000000,
        authTtl: 60000,
        authLimit: AUTH_LIMIT,
      }),
    })
    .compile();

  app = moduleFixture.createNestApplication();
  await app.init();
});

afterAll(async () => {
  await app.close();
});

describe('Step-up routes use the auth rate limit (e2e)', () => {
  let userToken: string;

  beforeAll(async () => {
    const email = uniqueEmail('m8c-throttle');
    await http()
      .post('/auth/signup')
      .send({ firstName: 'Test', lastName: 'User', email, password: PASSWORD })
      .expect(201);
    const res = await http()
      .post('/auth/signin')
      .send({ email, password: PASSWORD })
      .expect(201);
    userToken = String(res.body.access_token);
  });

  const asUser = (req: request.Test) =>
    req.set('Authorization', `Bearer ${userToken}`);

  it('turning two-step off', async () => {
    await expectAuthLimit(() =>
      asUser(http().post('/auth/two-factor/disable')).send({
        password: 'not-the-password',
        code: '000000',
      }),
    );
  });

  it('replacing the recovery codes', async () => {
    await expectAuthLimit(() =>
      asUser(http().post('/auth/two-factor/recovery-codes')).send({
        password: 'not-the-password',
        code: '000000',
      }),
    );
  });

  it('starting and confirming two-step setup', async () => {
    await expectAuthLimit(() =>
      asUser(http().post('/auth/two-factor/setup')).send({}),
    );
    await expectAuthLimit(() =>
      asUser(http().post('/auth/two-factor/setup/confirm')).send({
        code: '000000',
      }),
    );
  });

  it("an administrator's reset of a member's two-step", async () => {
    const res = await http()
      .post('/auth/signin')
      .send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })
      .expect(201);
    const asAdmin = (req: request.Test) =>
      req
        .set('Authorization', `Bearer ${res.body.access_token}`)
        .set('organization-id', String(res.body.organization_id));

    await expectAuthLimit(() =>
      asAdmin(http().post('/ob/users/999999999/two-factor/reset')).send({
        password: 'not-the-password',
      }),
    );
  });
});

describe('Public invite and payment link routes use the auth rate limit (e2e)', () => {
  it('reading a payment link', async () => {
    await expectAuthLimit(() =>
      http().get('/payment-links/00000000-0000-4000-8000-000000000000/invoice'),
    );
  });

  it('checking an invite token', async () => {
    await expectAuthLimit(() => http().get('/invite/check/not-a-real-token'));
  });

  it('accepting an invite', async () => {
    await expectAuthLimit(() =>
      http().post('/invite/accept/not-a-real-token').send({
        firstName: 'A',
        lastName: 'B',
        password: PASSWORD,
      }),
    );
  });

  it('claiming an invite', async () => {
    await expectAuthLimit(() =>
      http()
        .post('/invite/claim/not-a-real-token')
        .send({ password: PASSWORD }),
    );
  });
});
