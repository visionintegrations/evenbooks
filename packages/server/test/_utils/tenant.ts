import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from '../init-app-test';

/** Auth + organization headers for one tenant. */
export type TenantAuth = { auth: string; org: string };

export const asTenant = (t: TenantAuth, r: request.Test) =>
  r.set('Authorization', t.auth).set('organization-id', t.org);

/**
 * Signs up a new user and builds a fresh organization for it, then waits until the tenant answers.
 * Use it when a spec needs books no other spec writes into (the shared kk@kk.com company receives
 * delayed background work, such as inventory cost jobs, queued by earlier specs).
 */
export const signUpFreshTenant = async (name: string): Promise<TenantAuth> => {
  const api = () => request(app.getHttpServer());
  const body = {
    firstName: faker.person.firstName(),
    lastName: faker.person.lastName(),
    email: faker.internet.email().toLowerCase(),
    password: '1231231230',
  };
  await api().post('/auth/signup').send(body);
  const signin = await api()
    .post('/auth/signin')
    .send({ email: body.email, password: body.password });
  if (![200, 201].includes(signin.status)) {
    throw new Error(
      `sign-in failed: ${signin.status} ${JSON.stringify(signin.body)}`,
    );
  }
  const t: TenantAuth = {
    auth: `Bearer ${signin.body.access_token}`,
    org: signin.body.organization_id,
  };
  const build = await asTenant(t, api().post('/organization/build')).send({
    name,
    baseCurrency: 'USD',
    location: 'US',
    language: 'en',
    fiscalYear: 'january',
    timezone: 'US/Central',
  });
  const jobId = build.body?.data?.job_id ?? build.body?.data?.jobId;
  let last = `build answered ${build.status} ${JSON.stringify(build.body)}`;
  for (let i = 0; i < 100; i++) {
    if (jobId !== undefined) {
      const job = await asTenant(t, api().get(`/organization/build/${jobId}`));
      last = `job ${jobId}: ${job.status} ${JSON.stringify(job.body)}`;
      if (job.body?.state === 'failed') {
        throw new Error(`tenant build failed: ${last}`);
      }
    }
    const r = await asTenant(t, api().get('/accounts'));
    if (r.status === 200) return t;
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`tenant was not built in time; last: ${last}`);
};
