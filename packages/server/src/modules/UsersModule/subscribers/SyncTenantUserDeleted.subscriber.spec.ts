import { SyncTenantUserDeleteSubscriber } from './SyncTenantUserDeleted.subscriber';

describe('SyncTenantUserDeleteSubscriber', () => {
  const systemUserId = 10;
  const tenantId = 7;
  const trx = { id: 'trx' } as any;

  const mockQuery = (resultSize = 0) => ({
    where: jest.fn().mockReturnThis(),
    delete: jest.fn().mockResolvedValue(1),
    resultSize: jest.fn().mockResolvedValue(resultSize),
  });

  const buildSubscriber = ({
    systemUserId: tenantUserSystemUserId = systemUserId,
    remainingMemberships = 0,
    isMember = true,
  }: {
    systemUserId?: number | null;
    remainingMemberships?: number;
    isMember?: boolean;
  } = {}) => {
    const inviteQuery = mockQuery();
    const systemUserQuery = mockQuery();
    const apiKeyQuery = mockQuery();
    const userTenantQuery = {
      ...mockQuery(remainingMemberships),
      findOne: jest.fn().mockResolvedValue(isMember ? { id: 1 } : undefined),
    };
    const inviteAccounts = { revoke: jest.fn().mockResolvedValue(undefined) };
    const userInviteModel = { query: jest.fn().mockReturnValue(inviteQuery) };
    const systemUserModel = {
      query: jest.fn().mockReturnValue(systemUserQuery),
    };
    const apiKeyModel = { query: jest.fn().mockReturnValue(apiKeyQuery) };
    const userTenantModel = {
      query: jest.fn().mockReturnValue(userTenantQuery),
    };
    const systemKnex = {
      transaction: jest.fn(async (callback) => callback(trx)),
    };
    const tenancyContext = {
      getTenant: jest.fn().mockResolvedValue({ id: tenantId }),
    };
    const subscriber = new SyncTenantUserDeleteSubscriber(
      systemUserModel as any,
      userInviteModel as any,
      systemKnex as any,
      userTenantModel as any,
      apiKeyModel as any,
      tenancyContext as any,
      inviteAccounts as any,
    );
    const payload = {
      userId: 1,
      tenantUser: { systemUserId: tenantUserSystemUserId } as any,
    };
    return {
      subscriber,
      inviteAccounts,
      payload,
      inviteQuery,
      systemUserQuery,
      apiKeyQuery,
      userTenantQuery,
      apiKeyModel,
      userTenantModel,
      systemUserModel,
      systemKnex,
    };
  };

  it('removes the company keys, invites and membership, then deletes the system user with no companies left', async () => {
    const {
      subscriber,
      payload,
      inviteQuery,
      systemUserQuery,
      apiKeyQuery,
      userTenantQuery,
      apiKeyModel,
      userTenantModel,
      systemUserModel,
      systemKnex,
    } = buildSubscriber();

    await subscriber.syncSystemUserOnceUserDeleted(payload as any);

    const scoped = { userId: systemUserId, tenantId };
    expect(systemKnex.transaction).toHaveBeenCalledTimes(1);
    expect(apiKeyModel.query).toHaveBeenCalledWith(trx);
    expect(userTenantModel.query).toHaveBeenCalledWith(trx);
    expect(systemUserModel.query).toHaveBeenCalledWith(trx);
    expect(inviteQuery.where).toHaveBeenCalledWith(scoped);
    expect(apiKeyQuery.where).toHaveBeenCalledWith(scoped);
    expect(userTenantQuery.where).toHaveBeenCalledWith(scoped);
    expect(apiKeyQuery.where).toHaveBeenCalledWith('userId', systemUserId);
    expect(systemUserQuery.where).toHaveBeenCalledWith('id', systemUserId);
    expect(systemUserQuery.delete).toHaveBeenCalledTimes(1);

    // The keys go before the system user they reference.
    const keyDeleteOrder = apiKeyQuery.delete.mock.invocationCallOrder[0];
    const userDeleteOrder = systemUserQuery.delete.mock.invocationCallOrder[0];
    expect(keyDeleteOrder).toBeLessThan(userDeleteOrder);
  });

  it('keeps the system user when they still belong to another company', async () => {
    const {
      subscriber,
      payload,
      apiKeyQuery,
      userTenantQuery,
      systemUserQuery,
    } = buildSubscriber({ remainingMemberships: 1 });

    await subscriber.syncSystemUserOnceUserDeleted(payload as any);

    expect(apiKeyQuery.where).toHaveBeenCalledWith({
      userId: systemUserId,
      tenantId,
    });
    expect(userTenantQuery.delete).toHaveBeenCalledTimes(1);
    expect(apiKeyQuery.where).not.toHaveBeenCalledWith('userId', systemUserId);
    expect(systemUserQuery.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['has no linked account', { systemUserId: null }],
    ['never joined this company', { isMember: false }],
  ])('only takes back the invitation when the user %s', async (_n, given) => {
    const { subscriber, payload, systemKnex, inviteAccounts } =
      buildSubscriber(given);

    await subscriber.syncSystemUserOnceUserDeleted(payload as any);

    expect(systemKnex.transaction).not.toHaveBeenCalled();
    expect(inviteAccounts.revoke).toHaveBeenCalledWith(
      tenantId,
      payload.tenantUser,
    );
  });
});
