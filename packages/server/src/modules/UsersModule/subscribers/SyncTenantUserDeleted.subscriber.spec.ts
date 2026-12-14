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
  }: {
    systemUserId?: number | null;
    remainingMemberships?: number;
  } = {}) => {
    const inviteQuery = mockQuery();
    const systemUserQuery = mockQuery();
    const apiKeyQuery = mockQuery();
    const userTenantQuery = mockQuery(remainingMemberships);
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
    );
    const payload = {
      userId: 1,
      tenantUser: { systemUserId: tenantUserSystemUserId } as any,
    };
    return {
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

  it('does nothing when the tenant user has no linked system user', async () => {
    const { subscriber, payload, systemKnex } = buildSubscriber({
      systemUserId: null,
    });

    await subscriber.syncSystemUserOnceUserDeleted(payload as any);

    expect(systemKnex.transaction).not.toHaveBeenCalled();
  });
});
