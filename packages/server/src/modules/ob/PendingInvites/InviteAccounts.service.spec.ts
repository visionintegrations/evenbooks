import { InviteAccountsService } from './InviteAccounts.service';

// What `remove` does to the database: test/ob-multi-company-invite.e2e-spec.ts.
describe('InviteAccountsService', () => {
  const deadlock = Object.assign(new Error('deadlock'), {
    code: 'ER_LOCK_DEADLOCK',
  });
  const build = () => {
    const transaction = jest.fn().mockResolvedValue(undefined);
    const none = undefined as any;
    const service = new InviteAccountsService(none, none, none, none, none, {
      transaction,
    } as any);
    return { service, transaction };
  };

  it('repeats a whole removal that hit a deadlock', async () => {
    const { service, transaction } = build();
    transaction.mockRejectedValueOnce(deadlock);

    await service.remove(7, { email: 'person@example.com' } as any);
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  // An acceptance also changes the database of the company in there.
  it('does not repeat other transactions by itself', async () => {
    const { service, transaction } = build();
    transaction.mockRejectedValueOnce(deadlock);

    await expect(service.transaction(async () => 1)).rejects.toBe(deadlock);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
