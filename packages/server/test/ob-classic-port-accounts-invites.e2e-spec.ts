// Evenbooks M8 step 5 (design/m8-classic-e2e-port.md): account and invitation behaviour that only the classic
// `e2e/accounts.spec.ts` and `e2e/workspace-invites.spec.ts` checked at the engine level.
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

const api = () => request(app.getHttpServer());
const as = (r: request.Test) =>
  r
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);
const tag = () => `${Date.now()}${faker.string.alphanumeric(5)}`;

const addAccount = async (name: string, parentAccountId?: number) => {
  const res = await as(api().post('/accounts')).send({
    name,
    code: faker.string.alphanumeric(6).toUpperCase(),
    accountType: 'cash',
    ...(parentAccountId ? { parentAccountId } : {}),
  });
  expect(res.status).toBeLessThan(300);
  return res.body.id as number;
};

describe('Accounts and invitations, classic-only behaviour (e2e)', () => {
  it('refuses a new account without a name', async () => {
    const res = await as(api().post('/accounts')).send({
      code: 'ZZ01',
      accountType: 'cash',
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('"name"');
  });

  it('bulk-inactivates only the chosen sub-account, leaving its parent active', async () => {
    const t = tag();
    const parentId = await addAccount(`Port parent ${t}`);
    const childId = await addAccount(`Port child ${t}`, parentId);

    const res = await as(api().post('/accounts/bulk-inactivate')).send({
      ids: [childId],
    });
    expect(res.status).toBeLessThan(300);

    const one = async (id: number) =>
      (await as(api().get(`/accounts/${id}`))).body as {
        id: number;
        active: number | boolean;
      };
    expect(!!(await one(childId)).active).toBe(false);
    expect(!!(await one(parentId)).active).toBe(true);
  });

  it('bulk invite sends the new address and reports the one already in the company as failed', async () => {
    // kk@kk.com is the seeded owner (init-app-test), so inviting it again must fail.
    const roles = await as(api().get('/roles'));
    const admin = roles.body.find((r: { slug: string }) => r.slug === 'admin');
    const fresh = `port.invite.${tag()}@example.test`.toLowerCase();
    const first = await as(api().post('/invite/bulk')).send({
      invites: [{ email: fresh, roleId: admin.id }],
    });
    expect(first.status).toBe(201);
    expect(
      first.body.invited_users.map((u: { email: string }) => u.email),
    ).toEqual([fresh]);

    // An address already in the company beside a new one: only the new one is sent.
    const other = `port.invite.${tag()}@example.test`.toLowerCase();
    const second = await as(api().post('/invite/bulk')).send({
      invites: [
        { email: 'kk@kk.com', roleId: admin.id },
        { email: other, roleId: admin.id },
      ],
    });
    expect(second.status).toBe(201);
    expect(
      second.body.invited_users.map((u: { email: string }) => u.email),
    ).toEqual([other]);
    expect(
      second.body.failed_invites.map((f: { email: string }) => f.email),
    ).toEqual(['kk@kk.com']);
  });

  it('bulk invite refuses an entry without a role', async () => {
    const res = await as(api().post('/invite/bulk')).send({
      invites: [{ email: `port.invite.${tag()}@example.test`.toLowerCase() }],
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('roleId');
  });
});
