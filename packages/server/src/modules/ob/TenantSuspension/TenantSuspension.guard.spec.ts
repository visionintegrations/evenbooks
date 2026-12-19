import { Reflector } from '@nestjs/core';
import knexFactory from 'knex';
import { PublicRoute } from '@/modules/Auth/guards/jwt.guard';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';
import { TenantSuspensionGuard } from './TenantSuspension.guard';
import { TenantSuspensionService } from './TenantSuspension.service';

class Scoped {}
@TenantAgnosticRoute()
class Agnostic {}
@PublicRoute()
class Public {}

const SESSION = 'Bearer eyJ.a.b';
const API_KEY = 'Bearer bc_key';

describe('TenantSuspensionGuard', () => {
  let suspended: string[];
  let broken: boolean;
  let queries: { sql: string; bindings: readonly unknown[] }[];

  beforeEach(() => {
    suspended = ['org-1'];
    broken = false;
    queries = [];
  });

  const knex = knexFactory({ client: 'mysql2' });
  jest
    .spyOn(knex.client, 'acquireConnection')
    .mockImplementation(async () => ({}));
  jest.spyOn(knex.client, 'releaseConnection').mockResolvedValue(undefined);
  jest
    .spyOn(knex.client, '_query')
    .mockImplementation(async (_connection: any, obj: any) => {
      queries.push(obj);
      if (broken) throw new Error('database gone');
      const hit = obj.bindings.some((b: any) => suspended.includes(b));
      obj.response = [hit ? [{ id: 1 }] : [], []];
      return obj;
    });

  const run = (
    route: new () => unknown,
    authorization: string,
    organizationId?: string,
  ) => {
    const service = new TenantSuspensionService(
      ObTenantSuspension.bindKnex(knex) as any,
      TenantModel.bindKnex(knex) as any,
    );
    (service as any).logger = { error: jest.fn() };
    const guard = new TenantSuspensionGuard(
      new Reflector(),
      { get: () => organizationId } as any,
      service,
    );
    return guard.canActivate({
      getType: () => 'http',
      getHandler: () => () => undefined,
      getClass: () => route,
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization } }),
      }),
    } as any);
  };
  const refusedWith = (status: number, code: string) => ({
    status,
    response: { code, errors: [{ type: code }] },
  });

  it.each([
    ['a session', Scoped, SESSION],
    ['an API key', Scoped, API_KEY],
    ['an API key outside any company', Agnostic, API_KEY],
  ])('refuses %s of a suspended company', async (_name, route, auth) => {
    await expect(run(route, auth, 'org-1')).rejects.toMatchObject(
      refusedWith(403, 'COMPANY_SUSPENDED'),
    );
  });

  it.each([
    ['another company of the member', Scoped, SESSION, 'org-2'],
    ['a session outside any company', Agnostic, SESSION, 'org-1'],
    ['a public route', Public, '', 'org-1'],
  ])('lets %s through', async (_name, route, auth, organizationId) => {
    await expect(run(route, auth, organizationId)).resolves.toBe(true);
  });

  it('asks the database on each request, so a change applies at once', async () => {
    await expect(run(Scoped, SESSION, 'org-1')).rejects.toBeDefined();
    suspended = [];
    await expect(run(Scoped, SESSION, 'org-1')).resolves.toBe(true);
    suspended = ['org-1'];
    await expect(run(Scoped, SESSION, 'org-1')).rejects.toBeDefined();
    expect(queries).toHaveLength(3);
    expect(queries[0].sql).toMatch(/ob_tenant_suspensions.* in \(select/i);
  });

  it('refuses with another code when it cannot be read', async () => {
    broken = true;
    await expect(run(Scoped, SESSION, 'org-2')).rejects.toMatchObject(
      refusedWith(503, 'COMPANY_STATUS_UNAVAILABLE'),
    );
  });
});
