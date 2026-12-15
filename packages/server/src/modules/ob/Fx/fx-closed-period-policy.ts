import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';

/**
 * Evenbooks M8-FX R17: what a sibling payment re-post (R3/R14) does when it
 * would change the posting of a payment dated in a closed period.
 *
 * - 'refuse' (default, the owner has not decided otherwise): the change goes
 *   through the engine's transactions-locking guard, so it is refused with
 *   TRANSACTIONS_DATE_LOCKED unless the closing date is overridden; the whole
 *   operation (payment, credit apply, write-off) rolls back.
 * - 'adjust-in-open-period': keep the closed-period posting and post the
 *   residual cent as an adjustment in the open period. Declared, NOT built:
 *   selecting it fails loudly until the adjustment is written.
 *
 * Switching the behaviour = changing CLOSED_PERIOD_REPOST_POLICY (one line),
 * once the alternative exists. See the design note, slice 1b "R17 seam".
 */
export type ClosedPeriodRepostPolicy = 'refuse' | 'adjust-in-open-period';

export const CLOSED_PERIOD_REPOST_POLICY: ClosedPeriodRepostPolicy = 'refuse';

export const FX_CLOSED_PERIOD_POLICY_NOT_BUILT =
  'FX_CLOSED_PERIOD_POLICY_NOT_BUILT';

export interface ClosedPeriodRepostContext {
  /** Date of the re-posted payment (YYYY-MM-DD). */
  date: string | null;
  /** True when the re-post changed the payment's ledger rows. */
  changed: boolean;
  lockGroup: TransactionsLockingGroup;
  lockingGuard: {
    transactionsLockingGuard: (
      date: string,
      group: TransactionsLockingGroup,
    ) => Promise<void>;
  };
}

/** The single decision point for R17. Unchanged re-posts always pass. */
export const enforceClosedPeriodRepostPolicy = async (
  ctx: ClosedPeriodRepostContext,
  policy: ClosedPeriodRepostPolicy = CLOSED_PERIOD_REPOST_POLICY,
): Promise<void> => {
  if (!ctx.date || !ctx.changed) return;
  if (policy === 'refuse') {
    await ctx.lockingGuard.transactionsLockingGuard(ctx.date, ctx.lockGroup);
    return;
  }
  throw new Error(
    `${FX_CLOSED_PERIOD_POLICY_NOT_BUILT}: the '${policy}' policy for closed-period re-posts is not built yet.`,
  );
};
