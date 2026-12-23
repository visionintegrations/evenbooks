import { events } from '@/common/events/events';
import { DeleteUserService } from './DeleteUser.service';

// With real databases: test/ob-multi-company-invite.e2e-spec.ts.
describe('DeleteUserService', () => {
  const { onDeleted, onRemoved } = events.tenantUser;
  type Row = {
    id: number;
    active: boolean;
    isInviteAccepted: boolean;
    inviteAcceptedAt?: Date | null;
    systemUserId?: number;
    role?: { slug: string };
  };
  const deadlock = () =>
    Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });

  const build = () => {
    // How many documents of each kind name the user.
    const documents = { creditNotes: 0, vendorCredits: 0 };
    const documentModel = (kind: keyof typeof documents) => () => ({
      query: () => ({
        where: ({ userId }: any) => ({
          resultSize: async () => (userId === 2 ? documents[kind] : 0),
        }),
      }),
    });
    const deleting = jest.fn(async () => undefined);
    const transaction = jest.fn((work: any) => work({}));
    let rows: Row[] = [1, 2].map((id) => ({
      id,
      active: true,
      isInviteAccepted: true,
    }));
    const query = () => {
      const byId = (id: number) => {
        const found = rows.find((row) => row.id === id);
        let only: Partial<Row> = {};
        const one: any = {
          where: (values: Partial<Row>) => {
            only = values;
            return one;
          },
          forUpdate: () => one,
          withGraphFetched: () => one,
          then: (ok: any, fail: any) =>
            Promise.resolve(found && { ...found }).then(ok, fail),
          throwIfNotFound: async () => {
            if (!found) throw new Error('not found');
            return { ...found };
          },
          patch: async (values: Partial<Row>) => {
            Object.assign(found, values);
          },
          delete: async () => {
            await deleting();
            const before = rows.length;
            rows = rows.filter(
              (row) =>
                row !== found ||
                Object.entries(only).some(
                  ([key, value]) => row[key as keyof Row] !== value,
                ),
            );
            return before - rows.length;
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
    const emitAsync = jest.fn(async (event: string, { userId }: any) => {
      if (event !== events.tenantUser.onDeleted) return;
      const row = rows.find(({ id }) => id === userId);
      seen.push(row && { ...row });
    });
    const lock = jest.fn((_login: any, write: any) => write());
    const service = new DeleteUserService(
      (() => ({ query })) as any,
      { emitAsync } as any,
      { withTransaction: transaction } as any,
      { whileAnotherAdminStays: lock } as any,
      documentModel('creditNotes') as any,
      documentModel('vendorCredits') as any,
    );
    return {
      service,
      emitAsync,
      lock,
      emitted: () => emitAsync.mock.calls.map(([event]) => event),
      deleting,
      transaction,
      documents,
      seen,
      row: (id: number) => rows.find((r) => r.id === id),
    };
  };

  describe('the lock that keeps an Admin in the company', () => {
    const admin = {
      role: { slug: 'admin' },
      inviteAcceptedAt: new Date(),
      systemUserId: 20,
    };
    const logins = (lock: jest.Mock) => lock.mock.calls.map(([login]) => login);

    it('is taken once for an Admin', async () => {
      const { service, lock, row } = build();
      Object.assign(row(2)!, admin);
      await service.deleteUser(2);
      expect(logins(lock)).toEqual([20]);
      expect(row(2)).toBeUndefined();
    });

    it.each([
      ['somebody else', { role: { slug: 'staff' } }],
      ['an Admin who is still accepting', { inviteAcceptedAt: null }],
    ])('is not taken for %s', async (_name, fields) => {
      const { service, lock, row } = build();
      Object.assign(row(2)!, admin, fields);
      await service.deleteUser(2);
      expect(logins(lock)).toEqual([null]);
      expect(row(2)).toBeUndefined();
    });

    it('is taken after all for somebody who just became an Admin', async () => {
      const { service, lock, emitAsync, row } = build();
      Object.assign(row(2)!, admin, { role: { slug: 'staff' } });
      lock.mockImplementationOnce(async (_login, write) => {
        Object.assign(row(2)!, admin);
        return write();
      });
      lock.mockImplementationOnce(async () => {
        // Nothing was changed without the lock.
        expect(row(2)).toMatchObject({ active: true });
        throw new Error('the last Admin');
      });
      await expect(service.deleteUser(2)).rejects.toThrow('the last Admin');
      expect(logins(lock)).toEqual([null, 20]);
      expect(row(2)).toMatchObject({ active: true });
      expect(emitAsync).not.toHaveBeenCalled();
    });
  });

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

  it.each([
    ['active', { active: true }],
    ['deactivated', { active: false }],
    ['invited', { active: true, isInviteAccepted: false }],
    ['invited and deactivated', { active: false, isInviteAccepted: false }],
  ])('deletes a user who was %s', async (_name, fields) => {
    const { service, emitted, row } = build();
    Object.assign(row(2)!, fields);
    await service.deleteUser(2);
    expect(row(2)).toBeUndefined();
    expect(emitted()).toEqual([onDeleted, onRemoved]);
  });

  it('keeps the user when they were added again meanwhile', async () => {
    const { service, emitted, emitAsync, row } = build();
    emitAsync.mockImplementationOnce(async () => {
      row(2)!.active = true;
    });
    await service.deleteUser(2);
    expect(row(2)).toMatchObject({ active: true });
    expect(emitted()).toEqual([onDeleted]);
  });

  it('can be repeated when a step after the first one failed', async () => {
    const { service, emitAsync, emitted, row } = build();
    emitAsync.mockRejectedValueOnce(new Error('no connection'));

    await expect(service.deleteUser(2)).rejects.toThrow('no connection');
    expect(row(2)).toMatchObject({ active: false });

    await service.deleteUser(2);
    expect(emitted()).toEqual([onDeleted, onDeleted, onRemoved]);
    expect(row(2)).toBeUndefined();
  });

  it('tells that the user is gone once, also when the last step is repeated', async () => {
    const { service, emitted, deleting } = build();
    deleting.mockRejectedValueOnce(new Error('no connection'));

    await expect(service.deleteUser(2)).rejects.toThrow('no connection');
    expect(emitted()).toEqual([onDeleted]);

    await service.deleteUser(2);
    expect(emitted()).toEqual([onDeleted, onDeleted, onRemoved]);
  });

  it('says nothing when another request deleted the user first', async () => {
    const { service, emitted, emitAsync } = build();
    emitAsync.mockImplementationOnce(async () => {
      await service.deleteUser(2);
    });
    await service.deleteUser(2);
    expect(emitted().filter((event) => event === onRemoved)).toHaveLength(1);
  });

  it('repeats only the step that hit a deadlock', async () => {
    const { service, emitted, deleting, transaction, row } = build();
    transaction.mockRejectedValueOnce(deadlock());
    deleting.mockRejectedValueOnce(deadlock());
    await service.deleteUser(2);

    expect(transaction).toHaveBeenCalledTimes(2);
    expect(deleting).toHaveBeenCalledTimes(2);
    expect(emitted()).toEqual([onDeleted, onRemoved]);
    expect(row(2)).toBeUndefined();
  });

  it.each(['creditNotes', 'vendorCredits'] as const)(
    'changes nothing when %s name the user',
    async (kind) => {
      const { service, documents, emitAsync, row } = build();
      documents[kind] = 1;

      await expect(service.deleteUser(2)).rejects.toMatchObject({
        type: 'USER_HAS_ASSOCIATED_TRANSACTIONS',
      });
      expect(row(2)).toMatchObject({ active: true });
      expect(emitAsync).not.toHaveBeenCalled();
    },
  );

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
