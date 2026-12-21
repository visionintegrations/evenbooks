import { events } from '@/common/events/events';
import { InviteTenantUserService } from './InviteUser.service';

describe('InviteTenantUserService: resend', () => {
  const build = (user: Record<string, unknown>) => {
    const emitAsync = jest.fn().mockResolvedValue([]);
    const service = new InviteTenantUserService(
      { emitAsync } as any,
      {} as any,
      (() => ({
        query: () => ({ findById: jest.fn().mockResolvedValue(user) }),
      })) as any,
      {} as any,
    );
    return { service, emitAsync };
  };
  const anHourAgo = () => new Date(Date.now() - 60 * 60 * 1000);

  it('resends to an active, pending user', async () => {
    const user = { id: 3, active: true, invitedAt: anHourAgo() };
    const { service, emitAsync } = build(user);

    await service.resendInvite(3);
    expect(emitAsync).toHaveBeenCalledWith(events.inviteUser.resendInvite, {
      user,
      inviteToken: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it.each([
    ['deactivated', { active: false, invitedAt: anHourAgo() }],
    ['mailed a minute ago', { active: true, invitedAt: new Date() }],
    [
      'already accepted',
      { active: true, invitedAt: anHourAgo(), inviteAcceptedAt: new Date() },
    ],
  ])('refuses a user who was %s', async (_name, user) => {
    const { service, emitAsync } = build({ id: 3, ...user });

    await expect(service.resendInvite(3)).rejects.toBeDefined();
    expect(emitAsync).not.toHaveBeenCalled();
  });
});
