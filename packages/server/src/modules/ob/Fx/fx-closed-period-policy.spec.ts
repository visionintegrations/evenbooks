import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import {
  CLOSED_PERIOD_REPOST_POLICY,
  enforceClosedPeriodRepostPolicy,
} from './fx-closed-period-policy';

/** Evenbooks M8-FX R17: the closed-period re-post decision lives in one place. */
describe('enforceClosedPeriodRepostPolicy (R17)', () => {
  const guard = () => {
    const calls: Array<[string, string]> = [];
    return {
      calls,
      transactionsLockingGuard: async (date: string, group: string) => {
        calls.push([date, group]);
        if (date < '2026-06-30') throw new Error('TRANSACTIONS_DATE_LOCKED');
      },
    };
  };

  it("defaults to 'refuse' (the owner has not chosen the alternative)", () => {
    expect(CLOSED_PERIOD_REPOST_POLICY).toBe('refuse');
  });

  it('refuse: a changed posting in a closed period goes through the lock guard and fails', async () => {
    const g = guard();
    await expect(
      enforceClosedPeriodRepostPolicy({
        date: '2026-01-15',
        changed: true,
        lockGroup: TransactionsLockingGroup.Sales,
        lockingGuard: g as any,
      }),
    ).rejects.toThrow('TRANSACTIONS_DATE_LOCKED');
    expect(g.calls).toEqual([['2026-01-15', TransactionsLockingGroup.Sales]]);
  });

  it('an unchanged re-post passes without asking the guard', async () => {
    const g = guard();
    await enforceClosedPeriodRepostPolicy({
      date: '2026-01-15',
      changed: false,
      lockGroup: TransactionsLockingGroup.Sales,
      lockingGuard: g as any,
    });
    expect(g.calls).toEqual([]);
  });

  it('the alternative is declared but not built: it fails loudly', async () => {
    await expect(
      enforceClosedPeriodRepostPolicy(
        {
          date: '2026-01-15',
          changed: true,
          lockGroup: TransactionsLockingGroup.Purchases,
          lockingGuard: guard() as any,
        },
        'adjust-in-open-period',
      ),
    ).rejects.toThrow('FX_CLOSED_PERIOD_POLICY_NOT_BUILT');
  });
});
