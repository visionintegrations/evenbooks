import { ProjectsService } from './Projects.service';

/**
 * M7.2: changing a project's customer re-checks its links under a row lock, inside the
 * same transaction as the update, so a document tagged meanwhile can't slip through.
 */
describe('ProjectsService.edit locking', () => {
  const make = (linked: boolean) => {
    const calls: string[] = [];
    const trx: any = (table: string) => ({
      where: () => ({
        first: async () => {
          calls.push(`links:${table}`);
          return linked && table === 'salesInvoices' ? { id: 1 } : undefined;
        },
      }),
    });
    const current = { id: 5, contactId: 10, name: 'P', status: 'in_progress' };
    const query = (t?: any) => {
      const b: any = {
        findById: () => b,
        throwIfNotFound: () => b,
        forUpdate: async () => {
          calls.push(`forUpdate:${t === trx ? 'trx' : 'none'}`);
          return current;
        },
        patchAndFetchById: async () => {
          calls.push(`patch:${t === trx ? 'trx' : 'none'}`);
          return current;
        },
        where: () => b,
        onBuild: () => b,
        first: async () => undefined,
        then: (r: any, j: any) => Promise.resolve(current).then(r, j),
      };
      return b;
    };
    const uow: any = {
      withTransaction: async (fn: any) => {
        calls.push('trx:start');
        return fn(trx);
      },
    };
    const knex = () => {
      throw new Error('links must be read inside the transaction');
    };
    const svc = new ProjectsService(
      uow,
      { get: () => 1 } as any,
      { emitAsync: async () => undefined } as any,
      knex as any,
      (() => ({ query })) as any,
      (() => ({
        query: () => ({ findById: async () => ({ id: 11, active: true }) }),
      })) as any,
      (async () => ({})) as any,
    );
    (svc as any).getOne = async () => current;
    return { svc, calls };
  };

  it('locks the project and reads its links in the update transaction', async () => {
    const { svc, calls } = make(false);
    await svc.edit(5, { name: 'P', customerId: 11 } as any);
    expect(calls).toEqual([
      'trx:start',
      'forUpdate:trx',
      ...calls.filter((c) => c.startsWith('links:')),
      'patch:trx',
    ]);
    expect(calls.some((c) => c.startsWith('links:'))).toBe(true);
  });

  it('refuses a customer change when the project has links', async () => {
    const { svc } = make(true);
    await expect(
      svc.edit(5, { name: 'P', customerId: 11 } as any),
    ).rejects.toMatchObject({ errorType: 'PROJECT_HAS_TRANSACTIONS' });
  });
});
