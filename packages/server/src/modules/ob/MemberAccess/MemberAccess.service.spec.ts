import { MemberAccessService } from './MemberAccess.service';

describe('MemberAccessService.readAccess', () => {
  it('keeps a company that cannot be read out of both sets', async () => {
    let organizationId: string;
    const cls = {
      run: (work: () => unknown) => work(),
      resolveProxyProviders: async () => undefined,
      set: (_key: string, value: string) => (organizationId = value),
    };
    const users = () => {
      const current = organizationId;
      return {
        query: () => ({
          select: () => ({
            findOne: async () => {
              if (current === 'broken') throw new Error('no database');
              return current === 'closed' ? { id: 1 } : undefined;
            },
          }),
        }),
      };
    };
    const service = new MemberAccessService(
      cls as any,
      users as any,
      {} as any,
    );
    jest.spyOn((service as any).logger, 'error').mockImplementation();

    const companies = ['open', 'closed', 'broken'].map((organizationId, i) => ({
      id: i + 1,
      organizationId,
      isReady: true,
    }));
    expect(await service.readAccess(9, companies as any)).toEqual({
      active: new Set([1]),
      inactive: new Set([2]),
    });
  });
});
