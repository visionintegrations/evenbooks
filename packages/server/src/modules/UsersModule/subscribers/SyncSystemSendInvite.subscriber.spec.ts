import { events } from '@/common/events/events';
import { SyncSystemSendInviteSubscriber } from './SyncSystemSendInvite.subscriber';

describe('SyncSystemSendInviteSubscriber: resend', () => {
  it('replaces the token, restarts the resend limit and mails the new link', async () => {
    const inviter = { id: 1, systemUserId: 10, firstName: 'Pat' };
    const invite = { email: 'invitee@example.com', token: 'new-token' };
    const patch = jest.fn().mockResolvedValue(1);
    const findById = jest.fn(() => ({ patch }));
    const findOne = jest.fn().mockResolvedValue(inviter);
    const remove = jest.fn().mockResolvedValue(1);
    const where = jest.fn(() => ({ delete: remove }));
    const insert = jest.fn().mockResolvedValue(invite);
    const emitAsync = jest.fn().mockResolvedValue([]);

    const subscriber = new SyncSystemSendInviteSubscriber(
      (() => ({ query: () => ({ findById, findOne }) })) as any,
      {} as any,
      { query: () => ({ where, insert }) } as any,
      { emitAsync } as any,
      {
        getTenant: jest.fn().mockResolvedValue({ id: 7 }),
        getSystemUser: jest.fn().mockResolvedValue({ id: 10 }),
      } as any,
    );
    const user = { id: 3, systemUserId: 30, email: 'invitee@example.com' };

    await subscriber.syncResendInviteSystemUser({
      inviteToken: 'new-token',
      user,
    } as any);

    expect(where).toHaveBeenCalledWith({ userId: 30, tenantId: 7 });
    expect(insert).toHaveBeenCalledWith({
      email: 'invitee@example.com',
      tenantId: 7,
      userId: 30,
      token: 'new-token',
    });
    expect(findById).toHaveBeenCalledWith(3);
    expect(patch).toHaveBeenCalledWith({ invitedAt: expect.any(Date) });
    expect(findOne).toHaveBeenCalledWith({ systemUserId: 10 });
    expect(emitAsync).toHaveBeenCalledWith(
      events.inviteUser.sendInviteTenantSynced,
      { invite, user, invitingUser: inviter },
    );
  });
});
