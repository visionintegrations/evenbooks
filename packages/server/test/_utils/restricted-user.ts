// Evenbooks e2e helper: sign in a new user of the test organization whose role has only the given
// permissions (same flow as ob-bill-approvals.e2e-spec.ts).
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { Knex } from 'knex';
import { app, orgainzationId } from '../init-app-test';
import { SystemKnexConnection } from '../../src/modules/System/SystemDB/SystemDB.constants';
import { authHeaders } from './gl';

export type Authed = (r: request.Test) => request.Test;

export const allow = (subject: string, abilities: string[]) =>
  abilities.map((ability) => ({ subject, ability, value: true }));

export async function signInRestrictedUser(
  permissions: { subject: string; ability: string; value: boolean }[],
): Promise<Authed> {
  const api = () => request(app.getHttpServer());
  const role = await api()
    .post('/roles')
    .set(authHeaders())
    .send({
      roleName: `Limited ${faker.string.alphanumeric(8)}`,
      roleDescription: 'e2e: restricted role',
      permissions,
    });
  expect(role.status).toBe(201);
  const roleId = role.body.data?.id ?? role.body.id;
  const email = faker.internet.email().toLowerCase();
  const password = 'StrongPassword123!';
  await api()
    .patch('/invite')
    .set(authHeaders())
    .send({ email, roleId })
    .expect(200);
  const invite = await app
    .get<Knex>(SystemKnexConnection)('user_invites')
    .where({ email })
    .first();
  await api()
    .post(`/invite/accept/${invite.token}`)
    .send({ firstName: 'Limited', lastName: 'User', password })
    .expect(201);
  const signin = await api().post('/auth/signin').send({ email, password });
  expect([200, 201]).toContain(signin.status);
  return (r: request.Test) =>
    r
      .set('Authorization', `Bearer ${signin.body.access_token}`)
      .set('organization-id', orgainzationId);
}
