import { IS_PUBLIC_ROUTE } from '@/modules/Auth/Auth.constants';
import { IS_TENANT_AGNOSTIC } from '@/modules/Tenancy/TenancyGlobal.guard';
import { MemberAccessGuard } from './MemberAccess.guard';

describe('MemberAccessGuard', () => {
  const refusal = new Error('MEMBER_INACTIVE');
  const run = (authorization: string, ...metadata: string[]) => {
    const context = {
      getType: () => 'http',
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization } }),
      }),
    };
    const guard = new MemberAccessGuard(
      { getAllAndOverride: (key: string) => metadata.includes(key) } as any,
      { get: (key: string) => (key === 'userId' ? 10 : 'org') } as any,
      { assertActive: jest.fn().mockRejectedValue(refusal) } as any,
    );
    return guard.canActivate(context as any);
  };

  it('refuses a session and an API key in the company', async () => {
    await expect(run('Bearer session')).rejects.toBe(refusal);
    await expect(run('Bearer bc_key')).rejects.toBe(refusal);
  });

  it('refuses only the API key on a route outside any company', async () => {
    await expect(run('Bearer session', IS_TENANT_AGNOSTIC)).resolves.toBe(true);
    await expect(run('Bearer bc_key', IS_TENANT_AGNOSTIC)).rejects.toBe(
      refusal,
    );
  });

  it('leaves public routes alone', async () => {
    await expect(run('', IS_PUBLIC_ROUTE)).resolves.toBe(true);
  });
});
