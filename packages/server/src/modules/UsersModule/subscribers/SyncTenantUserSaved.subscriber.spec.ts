import { SyncTenantUserMutateSubscriber } from './SyncTenantUserSaved.subscriber';

describe('SyncTenantUserMutateSubscriber', () => {
  const systemUserId = 10;
  const tenantId = 7;

  const build = (companies: number[], email = 'new@example.com') => {
    const login = { id: systemUserId, email, verifyToken: 'open' };
    const systemUserQuery = {
      where: jest.fn().mockReturnThis(),
      whereNotExists: jest.fn().mockReturnThis(),
      patch: jest.fn().mockResolvedValue(1),
      findById: jest.fn(() => ({ forUpdate: async () => login })),
    };
    const membershipQuery = {
      // The database returns BIGINT ids as text.
      where: jest
        .fn()
        .mockResolvedValue(companies.map((id) => ({ tenantId: String(id) }))),
    };
    const inviteAccounts = {
      remove: jest.fn().mockResolvedValue(undefined),
      transaction: jest.fn((work: any) => work({})),
    };
    const subscriber = new SyncTenantUserMutateSubscriber(
      { query: () => systemUserQuery } as any,
      { query: () => membershipQuery } as any,
      { getTenant: jest.fn().mockResolvedValue({ id: tenantId }) } as any,
      inviteAccounts as any,
    );
    return { subscriber, systemUserQuery, membershipQuery, inviteAccounts };
  };

  const user = (given = {}) => ({
    id: 3,
    systemUserId,
    firstName: 'New',
    lastName: 'Name',
    email: 'new@example.com',
    ...given,
  });
  const edited = (given = {}, old = {}) =>
    ({
      userId: 3,
      tenantUser: user(given),
      oldTenantUser: user({ ...given, email: 'old@example.com', ...old }),
    }) as any;

  // Not linked yet; linked by an older invitation; linked and in another
  // company only.
  const notJoined: Array<[string, number | null, number[]]> = [
    ['has no linked account', null, []],
    ['is in no company', systemUserId, []],
    ['is in another company only', systemUserId, [8]],
  ];

  describe('editing', () => {
    it('updates the account of a member of this company only', async () => {
      const { subscriber, systemUserQuery, membershipQuery, inviteAccounts } =
        build([tenantId]);
      await subscriber.syncSystemUserOnceEdited(edited());

      expect(membershipQuery.where).toHaveBeenCalledWith({
        userId: systemUserId,
      });
      expect(systemUserQuery.where).toHaveBeenCalledWith({ id: systemUserId });
      expect(systemUserQuery.patch).toHaveBeenCalledWith({
        firstName: 'New',
        lastName: 'Name',
        email: 'new@example.com',
      });
      expect(inviteAccounts.remove).not.toHaveBeenCalled();
    });

    it('a changed email starts without proof and with a new token', async () => {
      const { subscriber, systemUserQuery } = build(
        [tenantId],
        'old@example.com',
      );
      await subscriber.syncSystemUserOnceEdited(edited());

      const [saved] = systemUserQuery.patch.mock.calls[0];
      expect(saved).toMatchObject({
        email: 'new@example.com',
        emailProvenAt: null,
        verifyToken: expect.stringMatching(/^[0-9a-f]{128}$/),
      });
    });

    it('leaves an account that other companies share alone', async () => {
      const { subscriber, systemUserQuery, inviteAccounts } = build([
        tenantId,
        8,
      ]);
      await subscriber.syncSystemUserOnceEdited(edited());

      expect(systemUserQuery.patch).not.toHaveBeenCalled();
      expect(inviteAccounts.remove).not.toHaveBeenCalled();
    });

    it.each(notJoined)(
      'revokes the old link when the email changes and the user %s',
      async (_name, linkedTo, companies) => {
        const { subscriber, systemUserQuery, inviteAccounts } =
          build(companies);
        const payload = edited({ systemUserId: linkedTo });
        await subscriber.syncSystemUserOnceEdited(payload);

        expect(systemUserQuery.patch).not.toHaveBeenCalled();
        expect(inviteAccounts.remove).toHaveBeenCalledTimes(1);
        expect(inviteAccounts.remove).toHaveBeenCalledWith(
          tenantId,
          payload.oldTenantUser,
        );
      },
    );

    it('keeps the link of an invited user whose email stays the same', async () => {
      const { subscriber, systemUserQuery, inviteAccounts } = build([]);
      await subscriber.syncSystemUserOnceEdited(
        edited({ systemUserId: null }, { email: 'new@example.com' }),
      );
      expect(systemUserQuery.patch).not.toHaveBeenCalled();
      expect(inviteAccounts.remove).not.toHaveBeenCalled();
    });
  });

  describe('activating and inactivating', () => {
    it('follows the only company of a member', async () => {
      const { subscriber, systemUserQuery, inviteAccounts } = build([tenantId]);
      const payload = { userId: 3, tenantUser: user() } as any;

      await subscriber.syncSystemUserOnceInactivated(payload);
      expect(systemUserQuery.patch).toHaveBeenLastCalledWith({ active: false });
      await subscriber.syncSystemUserOnceActivated(payload);
      expect(systemUserQuery.patch).toHaveBeenLastCalledWith({ active: true });
      expect(systemUserQuery.where.mock.calls).toEqual([
        [{ id: systemUserId }],
        // Not one that the system admin deactivated.
        [{ id: systemUserId, deactivatedByOperatorAt: null }],
      ]);
      expect(inviteAccounts.remove).not.toHaveBeenCalled();
    });

    it('leaves an account that other companies share alone', async () => {
      const { subscriber, systemUserQuery, inviteAccounts } = build([
        tenantId,
        8,
      ]);
      const payload = { userId: 3, tenantUser: user() } as any;

      await subscriber.syncSystemUserOnceInactivated(payload);
      await subscriber.syncSystemUserOnceActivated(payload);
      expect(systemUserQuery.patch).not.toHaveBeenCalled();
      expect(inviteAccounts.remove).not.toHaveBeenCalled();
    });

    it.each(notJoined)(
      'never touches an account when the user %s',
      async (_name, linkedTo, companies) => {
        const { subscriber, systemUserQuery, inviteAccounts } =
          build(companies);
        const tenantUser = user({ systemUserId: linkedTo });

        await subscriber.syncSystemUserOnceActivated({
          userId: 3,
          tenantUser,
        } as any);
        expect(inviteAccounts.remove).not.toHaveBeenCalled();

        await subscriber.syncSystemUserOnceInactivated({
          userId: 3,
          tenantUser,
        } as any);
        expect(inviteAccounts.remove).toHaveBeenCalledWith(
          tenantId,
          tenantUser,
        );
        expect(systemUserQuery.patch).not.toHaveBeenCalled();
      },
    );
  });
});
