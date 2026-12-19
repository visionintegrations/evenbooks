import { Knex } from 'knex';
import { DisconnectPlaidItemOnAccountDeleted } from '@/modules/BankingAccounts/subscribers/DisconnectPlaidItemOnAccountDeleted';
import { rollbackTrialRun } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { createOfflineKnex, hooksSettled } from './testing';

describe('disconnecting the bank feed of a deleted account', () => {
  let db: Knex;
  let itemRemove: jest.Mock;
  let subscriber: DisconnectPlaidItemOnAccountDeleted;

  beforeEach(() => {
    ({ db } = createOfflineKnex());
    itemRemove = jest.fn().mockResolvedValue({});
    const item = { plaidAccessToken: 'access-token' };
    const plaidItemQuery = {
      findOne: () =>
        Object.assign(Promise.resolve(item), {
          delete: () => Promise.resolve(1),
        }),
    };
    const accountQuery = { where: () => ({ patch: async () => 1 }) };
    subscriber = new DisconnectPlaidItemOnAccountDeleted(
      { itemRemove } as any,
      (() => ({ query: () => plaidItemQuery })) as any,
      (() => ({ query: () => accountQuery })) as any,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    return db.destroy();
  });

  const deleteAccount = (trx: Knex.Transaction) =>
    subscriber.handleDisconnectPlaidItemOnAccountDelete({
      oldAccount: { plaidItemId: 'item-1' },
      trx,
    } as any);

  it('waits for the deletion to commit', async () => {
    const trx = await db.transaction();
    await deleteAccount(trx);
    await hooksSettled();
    expect(itemRemove).not.toHaveBeenCalled();

    await trx.commit();
    await hooksSettled();
    expect(itemRemove).toHaveBeenCalledTimes(1);
    expect(itemRemove).toHaveBeenCalledWith({ access_token: 'access-token' });
  });

  it('keeps the feed connected when the deletion is only a trial run', async () => {
    const trx = await db.transaction();
    await deleteAccount(trx);
    await rollbackTrialRun(trx);
    await hooksSettled();
    expect(itemRemove).not.toHaveBeenCalled();
  });

  it('logs a failed call', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    itemRemove.mockRejectedValue(new Error('The provider is down.'));

    const trx = await db.transaction();
    await deleteAccount(trx);
    await trx.commit();
    await hooksSettled();
    expect(log).toHaveBeenCalledTimes(1);
    // The message only: the request of the error carries the access token.
    expect(log.mock.calls[0].join(' ')).toContain('The provider is down.');
    expect(JSON.stringify(log.mock.calls)).not.toContain('access-token');
  });
});
