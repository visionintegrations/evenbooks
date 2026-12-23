import { ERRORS } from '../Users.constants';
import { SyncTenantAcceptInviteSubscriber } from './SyncTenantAcceptInvite.subscriber';

describe('SyncTenantAcceptInviteSubscriber', () => {
  const accept = async (found: { id: number } | undefined, patched: number) => {
    const query: any = {
      whereNull: jest.fn(() => query),
      where: jest.fn(() => query),
      findOne: jest.fn().mockResolvedValue(found),
      patch: jest.fn().mockResolvedValue(patched),
    };
    const subscriber = new SyncTenantAcceptInviteSubscriber((() => ({
      query: () => query,
    })) as any);
    const result = subscriber.syncTenantAcceptInvite({
      inviteToken: { email: 'person@example.com', userId: 10 },
      user: { id: 10, email: 'person@example.com' },
    } as any);
    return { query, result };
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
    const { result } = await accept(found, patched);
    await expect(result).rejects.toMatchObject({
      errorType: ERRORS.INVITE_TOKEN_INVALID,
    });
  });
});
