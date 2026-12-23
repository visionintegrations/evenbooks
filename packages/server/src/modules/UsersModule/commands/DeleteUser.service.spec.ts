import { events } from '@/common/events/events';
import { DeleteUserService } from './DeleteUser.service';

// With real databases: test/ob-multi-company-invite.e2e-spec.ts.
describe('DeleteUserService', () => {
  type Row = { id: number; active: boolean; isInviteAccepted: boolean };

  const build = () => {
    let rows: Row[] = [1, 2].map((id) => ({
      id,
      active: true,
      isInviteAccepted: true,
    }));
    const query = () => {
      const byId = (id: number) => {
        const found = rows.find((row) => row.id === id);
        const one: any = {
          forUpdate: () => one,
          throwIfNotFound: async () => {
            if (!found) throw new Error('not found');
            return { ...found };
          },
          patch: async (values: Partial<Row>) => {
            Object.assign(found, values);
          },
          delete: async () => {
            rows = rows.filter((row) => row !== found);
          },
        };
        return one;
      };
      return {
        findById: byId,
        select: () => ({
          whereNotNull: async () => rows.filter((row) => row.isInviteAccepted),
        }),
      };
    };
    // What the company has for the user while the event is handled.
    const seen: Array<Row | undefined> = [];
    const emitAsync = jest.fn(async (_event: string, { userId }: any) => {
      const row = rows.find(({ id }) => id === userId);
      seen.push(row && { ...row });
    });
    const service = new DeleteUserService(
      (() => ({ query })) as any,
      { emitAsync } as any,
      { withTransaction: (work: any) => work({}) } as any,
    );
    return {
      service,
      emitAsync,
      seen,
      row: (id: number) => rows.find((r) => r.id === id),
    };
  };

  it('closes the access first, and deletes the user last', async () => {
    const { service, emitAsync, seen, row } = build();
    await service.deleteUser(2);

    expect(emitAsync).toHaveBeenCalledWith(events.tenantUser.onDeleted, {
      userId: 2,
      tenantUser: expect.objectContaining({ id: 2 }),
    });
    expect(seen).toEqual([expect.objectContaining({ id: 2, active: false })]);
    expect(row(2)).toBeUndefined();
    expect(row(1)).toMatchObject({ active: true });
  });

  it('can be repeated when a step after the first one failed', async () => {
    const { service, emitAsync, row } = build();
    emitAsync.mockRejectedValueOnce(new Error('no connection'));

    await expect(service.deleteUser(2)).rejects.toThrow('no connection');
    expect(row(2)).toMatchObject({ active: false });

    await service.deleteUser(2);
    expect(emitAsync).toHaveBeenCalledTimes(2);
    expect(row(2)).toBeUndefined();
  });

  it('keeps the last user as they are', async () => {
    const { service, emitAsync, row } = build();
    await service.deleteUser(2);
    emitAsync.mockClear();

    await expect(service.deleteUser(1)).rejects.toMatchObject({
      errorType: 'CANNOT_DELETE_LAST_USER',
    });
    expect(row(1)).toMatchObject({ active: true });
    expect(emitAsync).not.toHaveBeenCalled();
  });
});
