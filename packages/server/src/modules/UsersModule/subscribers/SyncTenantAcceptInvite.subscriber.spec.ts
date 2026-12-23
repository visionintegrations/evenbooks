import { ERRORS } from '../Users.constants';
import { SyncTenantAcceptInviteSubscriber } from './SyncTenantAcceptInvite.subscriber';

describe('SyncTenantAcceptInviteSubscriber', () => {
  type Found = { id: number } & Record<string, unknown>;
  const accept = async (
    found: Found | undefined,
    patched: number,
    ...failures: Error[]
  ) => {
    const query: any = {
      whereNull: jest.fn(() => query),
      where: jest.fn(() => query),
      findOne: jest.fn().mockResolvedValue(found),
      whereNotNull: jest.fn(() => query),
      patch: jest.fn().mockResolvedValue(patched),
    };
    failures.forEach((error) => query.patch.mockRejectedValueOnce(error));
    const payload: any = {
      inviteToken: { email: 'person@example.com', userId: 10 },
      user: { id: 10, email: 'person@example.com' },
    };
    const subscriber = new SyncTenantAcceptInviteSubscriber((() => ({
      query: () => query,
    })) as any);
    const result = subscriber.syncTenantAcceptInvite(payload);
    return { query, result, payload };
  };

  it('links the pending, active user to the account', async () => {
    const { query, result } = await accept({ id: 3 }, 1);
    await expect(result).resolves.toBeUndefined();
    expect(query.whereNull).toHaveBeenLastCalledWith('inviteAcceptedAt');
    expect(query.where).toHaveBeenCalledWith({ active: true });
    expect(query.where).toHaveBeenLastCalledWith({ id: 3 });
    expect(query.patch).toHaveBeenCalledWith(
      expect.objectContaining({ systemUserId: 10 }),
    );
  });

  it.each([
    ['is not there', undefined, 0],
    ['was removed or deactivated meanwhile', { id: 3 }, 0],
  ])('refuses when the user %s', async (_name, found, patched) => {
    const { result, payload } = await accept(found, patched);
    await expect(result).rejects.toMatchObject({
      errorType: ERRORS.INVITE_TOKEN_INVALID,
    });
    expect(payload.undo).toBeUndefined();
  });

  it('refuses when the user was removed while a deadlock was resolved', async () => {
    const deadlock = Object.assign(new Error('deadlock'), {
      code: 'ER_LOCK_DEADLOCK',
    });
    const { query, result } = await accept({ id: 3 }, 0, deadlock);
    await expect(result).rejects.toMatchObject({
      errorType: ERRORS.INVITE_TOKEN_INVALID,
    });
    expect(query.patch).toHaveBeenCalledTimes(2);
  });

  it('can put the user back as they were, but not make them active', async () => {
    const before = {
      firstName: null,
      lastName: null,
      email: 'invited@example.com',
      systemUserId: null,
    };
    const { query, result, payload } = await accept(
      { id: 3, active: true, roleId: 2, ...before },
      1,
    );
    await result;
    query.where.mockClear();
    await payload.undo();

    // Only while the user is linked to the account that tried to join.
    expect(query.where).toHaveBeenCalledWith({ id: 3, systemUserId: 10 });
    expect(query.whereNotNull).toHaveBeenCalledWith('inviteAcceptedAt');
    expect(query.patch).toHaveBeenLastCalledWith({
      ...before,
      inviteAcceptedAt: null,
    });
  });
});
