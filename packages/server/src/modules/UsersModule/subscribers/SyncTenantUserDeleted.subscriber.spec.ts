import { SyncTenantUserDeleteSubscriber } from './SyncTenantUserDeleted.subscriber';

// What `remove` does to the database: test/ob-multi-company-invite.e2e-spec.ts.
describe('SyncTenantUserDeleteSubscriber', () => {
  const build = (tenant?: { id: number }) => {
    const remove = jest.fn().mockResolvedValue(undefined);
    const subscriber = new SyncTenantUserDeleteSubscriber(
      { getTenant: jest.fn().mockResolvedValue(tenant) } as any,
      { remove } as any,
    );
    return { subscriber, remove };
  };

  it.each([
    ['a member', 10],
    ['somebody who never joined', null],
  ])('removes %s from this company', async (_name, systemUserId) => {
    const { subscriber, remove } = build({ id: 7 });
    const tenantUser = {
      id: 1,
      email: 'person@example.com',
      systemUserId,
    } as any;
    await subscriber.syncSystemUserOnceUserDeleted({ userId: 1, tenantUser });
    expect(remove).toHaveBeenCalledWith(7, tenantUser, 1);
  });

  it('reports a failure', async () => {
    const payload = { userId: 1, tenantUser: {} } as any;
    await expect(
      build().subscriber.syncSystemUserOnceUserDeleted(payload),
    ).rejects.toThrow('Tenant not found');

    const { subscriber, remove } = build({ id: 7 });
    remove.mockRejectedValue(new Error('no connection'));
    await expect(
      subscriber.syncSystemUserOnceUserDeleted(payload),
    ).rejects.toThrow('no connection');
  });
});
