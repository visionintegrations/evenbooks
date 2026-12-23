import { events } from '@/common/events/events';
import { SyncSystemSendInviteSubscriber } from './SyncSystemSendInvite.subscriber';

describe('SyncSystemSendInviteSubscriber: resend', () => {
  it('replaces the token, restarts the resend limit and mails the new link', async () => {
    const inviter = { id: 1, systemUserId: 10, firstName: 'Pat' };
    const invite = { email: 'invitee@example.com', token: 'new-token' };
    const patch = jest.fn().mockResolvedValue(1);
    const findById = jest.fn(() => ({ patch }));
    const findOne = jest.fn().mockResolvedValue(inviter);
    const issue = jest.fn().mockResolvedValue(invite);
    const emitAsync = jest.fn().mockResolvedValue([]);

    const subscriber = new SyncSystemSendInviteSubscriber(
      (() => ({ query: () => ({ findById, findOne }) })) as any,
      { issue } as any,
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

    expect(issue).toHaveBeenCalledWith(7, user, 'new-token');
    expect(findById).toHaveBeenCalledWith(3);
    expect(patch).toHaveBeenCalledWith({ invitedAt: expect.any(Date) });
    expect(findOne).toHaveBeenCalledWith({ systemUserId: 10 });
    expect(emitAsync).toHaveBeenCalledWith(
      events.inviteUser.sendInviteTenantSynced,
      { invite, user, invitingUser: inviter },
    );
  });
});
