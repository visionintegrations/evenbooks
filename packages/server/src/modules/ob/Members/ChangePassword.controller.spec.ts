import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ClsService } from 'nestjs-cls';
import request = require('supertest');
import { getAppThrottlers } from '@/modules/App/AppThrottle.throttlers';
import { ObChangePasswordController } from './ChangePassword.controller';
import { ChangePasswordService } from './ChangePassword.service';

/**
 * Review fix B: POST /ob/auth/password is on the strict "auth" throttler.
 *
 * The Jest e2e app (AppThrottle.module.ts) sets every limit to 1,000,000
 * under Jest, so the 429 can't be reached there. This boots the real
 * controller over HTTP with the app's own throttlers and a low auth limit.
 * With the old `@Throttle({ auth: {} })` the "auth" throttler skipped the
 * route and every request succeeded.
 */
describe('ObChangePasswordController throttling', () => {
  let app: INestApplication;
  const change = jest.fn(async () => ({ changed: true, token: 't' }));

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({
          throttlers: getAppThrottlers({
            globalTtl: 60000,
            globalLimit: 100,
            authTtl: 60000,
            authLimit: 3,
          }),
        }),
      ],
      controllers: [ObChangePasswordController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: ChangePasswordService, useValue: { change } },
        { provide: ClsService, useValue: { get: () => 7 } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('answers 429 once the auth limit is used up', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await request(app.getHttpServer())
        .post('/ob/auth/password')
        .set('Authorization', 'Bearer x.y.z')
        .send({ currentPassword: 'a', newPassword: 'b' });
      codes.push(res.status);
    }
    expect(codes).toEqual([200, 200, 200, 429]);
    expect(change).toHaveBeenCalledTimes(3);
  });

  it('sends the auth rate-limit header', async () => {
    const res = await request(app.getHttpServer())
      .post('/ob/auth/password')
      .set('Authorization', 'Bearer x.y.z')
      .send({ currentPassword: 'a', newPassword: 'b' });
    expect(res.headers['x-ratelimit-limit-auth']).toBe('3');
  });
});
