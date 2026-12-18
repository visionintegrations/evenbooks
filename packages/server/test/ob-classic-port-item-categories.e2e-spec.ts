// Evenbooks M8 step 5 (design/m8-classic-e2e-port.md): item-category behaviour that only the classic
// `e2e/item-categories.spec.ts` checked. The web app has no category screen yet, so the engine keeps it here.
import request = require('supertest');
import { faker } from '@faker-js/faker';
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

const api = () => request(app.getHttpServer());
const as = (r: request.Test) =>
  r
    .set('organization-id', orgainzationId)
    .set('Authorization', AuthorizationHeader);
const uniqueName = () =>
  `Port category ${Date.now()}-${faker.string.alphanumeric(6)}`;

describe('Item categories, classic-only behaviour (e2e)', () => {
  it('refuses a category without a name', async () => {
    const res = await as(api().post('/item-categories')).send({
      description: faker.lorem.sentence(),
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('name');
  });

  it('lists a new category and renames it', async () => {
    const name = uniqueName();
    const created = await as(api().post('/item-categories')).send({ name });
    expect(created.status).toBe(201);
    const id = created.body.id as number;

    const list = await as(api().get('/item-categories'));
    expect(list.status).toBe(200);
    expect(list.body.find((c: { id: number }) => c.id === id)?.name).toBe(name);

    const newName = uniqueName();
    const edited = await as(api().put(`/item-categories/${id}`)).send({
      name: newName,
    });
    expect(edited.status).toBe(200);
    const one = await as(api().get(`/item-categories/${id}`));
    expect(one.status).toBe(200);
    expect(JSON.stringify(one.body)).toContain(newName);
    const again = await as(api().get('/item-categories'));
    const names = again.body.map((c: { name: string }) => c.name);
    expect(names).toContain(newName);
    expect(names).not.toContain(name);
  });

  it('refuses a second category with the same name', async () => {
    const name = uniqueName();
    expect(
      (await as(api().post('/item-categories')).send({ name })).status,
    ).toBe(201);
    const dup = await as(api().post('/item-categories')).send({ name });
    expect(dup.status).toBe(400);
    expect(dup.body.errors?.[0]?.type).toBe('CATEGORY_NAME_EXISTS');
  });
});
