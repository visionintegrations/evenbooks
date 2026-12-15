// Evenbooks M8 step 5 (design/m8-classic-e2e-port.md): branch and warehouse behaviour that only the classic
// `e2e/branches.spec.ts` and `e2e/warehouses.spec.ts` checked. ADR-0003 drops both screens from the web app, so the
// engine coverage lives here. Activating either feature changes the whole company (documents then need a branch or
// warehouse), so this spec signs up and builds its own company and never touches the shared seeded one.
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app } from './init-app-test';

const api = () => request(app.getHttpServer());
type Org = { auth: string; org: string };
let o: Org;
const as = (r: request.Test) =>
  r.set('Authorization', o.auth).set('organization-id', o.org);

/** Signs up and builds a fresh company; the build may be queued, so wait for it. */
const signUpFreshOrg = async (): Promise<Org> => {
  const body = {
    firstName: faker.person.firstName(),
    lastName: faker.person.lastName(),
    email:
      `port.bw.${Date.now()}.${faker.string.alphanumeric(5)}@example.test`.toLowerCase(),
    password: '1231231230',
  };
  await api().post('/auth/signup').send(body);
  const signin = await api()
    .post('/auth/signin')
    .send({ email: body.email, password: body.password });
  expect([200, 201]).toContain(signin.status);
  const fresh = {
    auth: `Bearer ${signin.body.access_token}`,
    org: signin.body.organization_id,
  };
  const build = await api()
    .post('/organization/build')
    .set('Authorization', fresh.auth)
    .set('organization-id', fresh.org)
    .send({
      name: 'Classic Port Branches Co',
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
      const job = await api()
        .get(`/organization/build/${jobId}`)
        .set('Authorization', fresh.auth)
        .set('organization-id', fresh.org);
      last = `job ${jobId}: ${job.status} ${JSON.stringify(job.body)}`;
      if (job.body?.state === 'failed')
        throw new Error(`build failed: ${last}`);
    }
    const r = await api()
      .get('/branches')
      .set('Authorization', fresh.auth)
      .set('organization-id', fresh.org);
    if (r.status === 200) return fresh;
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`company was not built in time; last: ${last}`);
};

type Place = {
  id: number;
  name: string;
  code: string;
  primary: number | boolean | null;
};

/** The same seven classic cases for branches and for warehouses; only the routes and seeded name differ. */
const cases = [
  {
    what: 'branches',
    base: '/branches',
    markPrimary: (id: number) => `/branches/${id}/mark-as-primary`,
    seeded: 'Head Branch',
  },
  {
    what: 'warehouses',
    base: '/warehouses',
    markPrimary: (id: number) => `/warehouses/${id}/mark-primary`,
    seeded: 'Primary Warehouse',
  },
];

describe('Branches and warehouses, classic-only behaviour (e2e)', () => {
  beforeAll(async () => {
    o = await signUpFreshOrg();
  }, 300_000);

  describe.each(cases)('$what', ({ base, markPrimary, seeded }) => {
    const list = async () => {
      const res = await as(api().get(base));
      expect(res.status).toBe(200);
      return res.body as Place[];
    };
    const primaries = async () => (await list()).filter((p) => !!p.primary);

    it('activating the feature creates one primary entry that the list shows', async () => {
      expect(await list()).toEqual([]);
      const res = await as(api().post(`${base}/activate`)).send({});
      expect(res.status).toBeLessThan(300);
      const after = await list();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ name: seeded });
      expect(!!after[0].primary).toBe(true);
    });

    it('refuses an entry without a name', async () => {
      const res = await as(api().post(base)).send({ code: 'NONAME' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('name');
    });

    it('creates, edits and deletes an entry', async () => {
      const name = `Port ${faker.string.alphanumeric(8)}`;
      const created = await as(api().post(base)).send({ name, code: 'PC1' });
      expect(created.status).toBe(201);
      const id = created.body.id as number;
      expect((await list()).find((p) => p.id === id)).toMatchObject({
        name,
        code: 'PC1',
      });

      const newName = `Port ${faker.string.alphanumeric(8)}`;
      const edited = await as(api().put(`${base}/${id}`)).send({
        name: newName,
        code: 'PC2',
      });
      expect(edited.status).toBe(200);
      const one = await as(api().get(`${base}/${id}`));
      expect(one.body).toMatchObject({ id, name: newName, code: 'PC2' });

      expect((await as(api().delete(`${base}/${id}`))).status).toBe(200);
      expect((await list()).some((p) => p.id === id)).toBe(false);
    });

    it('marking an entry as primary leaves it the only primary', async () => {
      const name = `Port ${faker.string.alphanumeric(8)}`;
      const created = await as(api().post(base)).send({ name, code: 'PM1' });
      expect(created.status).toBe(201);
      const id = created.body.id as number;
      expect((await primaries()).map((p) => p.name)).toEqual([seeded]);

      const res = await as(api().put(markPrimary(id))).send({});
      expect(res.status).toBe(200);
      expect((await primaries()).map((p) => p.id)).toEqual([id]);
    });
  });
});
