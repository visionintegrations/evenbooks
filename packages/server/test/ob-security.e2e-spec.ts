import request = require('supertest');
import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/modules/App/App.module';
import { GoogleAuthGuard } from '../src/modules/Auth/guards/Google.guard';
import { SystemUser } from '../src/modules/System/models/SystemUser';
import { TwoFactorService } from '../src/modules/Auth/two-factor/TwoFactor.service';
import { generateTotpCode } from '../src/modules/Auth/two-factor/totp';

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

const signup = async (prefix: string) => {
  const email = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const res = await request(app.getHttpServer())
    .post('/auth/signup')
    .send({ firstName: 'Test', lastName: 'User', email, password: PASSWORD })
    .expect(201);
  return { email, userId: Number(res.body.user_id) };
};

const enableTotp = async (userId: number) => {
  const twoFactor = app.get(TwoFactorService);
  const { secret } = await twoFactor.startSetup(userId);
  await twoFactor.confirmSetup(userId, generateTotpCode(secret));
  return secret;
};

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

    const res = await request(app.getHttpServer())
      .get('/auth/google/callback')
      .set('x-test-user-id', String(userId))
      .expect(302);

    const location = String(res.headers.location);
    expect(location).not.toMatch(/[?&#]token=/);
    expect(location).toContain('challenge_token=');
  });
});
