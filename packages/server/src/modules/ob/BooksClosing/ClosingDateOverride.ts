/**
 * Evenbooks (A1): closing-date override contract. The engine's TransactionsLockingGuard
 * consults the provider registered under CLOSING_DATE_OVERRIDE before it throws the
 * "transactions locked" error. See docs/evenbooks/design/a1-void-and-closing-date.md.
 */
export const CLOSING_DATE_OVERRIDE = 'OB_CLOSING_DATE_OVERRIDE';

export const CLOSING_DATE_PASSWORD_HEADER = 'x-closing-date-password';
export const CLOSING_DATE_ACK_HEADER = 'x-closing-date-acknowledge';

export interface ClosingDateOverrideHook {
  /**
   * Returns true when the locked write may proceed (override accepted and logged),
   * false to let the engine throw its own lock error, or throws a ServiceError that
   * tells the client how to override.
   */
  tryOverride(params: {
    transactionDate: unknown;
    lockingGroup: string;
  }): Promise<boolean>;
}

export type ClosingDateMode = 'warn' | 'password';

export interface ClosingDateConfig {
  closingDate: string | null;
  mode: ClosingDateMode;
  passwordHash: string | null;
}

export type OverrideDecision =
  | { outcome: 'engine' }
  | { outcome: 'allow'; method: 'acknowledged' | 'password' }
  | {
      outcome: 'reject';
      error:
        | 'CLOSING_DATE_WARNING'
        | 'CLOSING_DATE_PASSWORD_REQUIRED'
        | 'CLOSING_DATE_PASSWORD_INVALID';
    };

const truthy = (v: unknown) =>
  typeof v === 'string' && ['1', 'true', 'yes'].includes(v.toLowerCase());

/** The lock that rejected the write, with dates as `YYYY-MM-DD` strings. */
export interface LockContext {
  lockingGroup: string;
  transactionDate: string | null;
  /** lock_to_date of the active engine lock for `lockingGroup`. */
  activeLockToDate: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Only the Evenbooks closing date can be overridden: the engine lock must be the
 * `all` lock whose lock_to_date is the stored closing date, and the transaction must
 * fall on or before it. Module locks and locks set outside /closing-date keep the
 * engine's hard error.
 */
export function isClosingDateLock(
  config: ClosingDateConfig,
  lock: LockContext,
): boolean {
  return (
    lock.lockingGroup === 'all' &&
    DATE_RE.test(config.closingDate ?? '') &&
    lock.activeLockToDate === config.closingDate &&
    DATE_RE.test(lock.transactionDate ?? '') &&
    lock.transactionDate <= config.closingDate
  );
}

/**
 * Pure decision: what to do with a write that hits the lock, given the stored
 * configuration, the lock that fired, the request headers and a password check.
 */
export async function decideClosingDateOverride(
  config: ClosingDateConfig | null,
  lock: LockContext,
  headers: Record<string, unknown> | null | undefined,
  verifyPassword: (plain: string, hash: string) => Promise<boolean>,
): Promise<OverrideDecision> {
  // No Evenbooks closing date configured or no HTTP request: engine behaviour.
  if (!config || !config.closingDate || !headers) return { outcome: 'engine' };
  // Any other lock (module lock, different date): engine behaviour.
  if (!isClosingDateLock(config, lock)) return { outcome: 'engine' };

  if (config.mode === 'password') {
    const pw = headers[CLOSING_DATE_PASSWORD_HEADER];
    if (typeof pw !== 'string' || pw.length === 0) {
      return { outcome: 'reject', error: 'CLOSING_DATE_PASSWORD_REQUIRED' };
    }
    if (
      !config.passwordHash ||
      !(await verifyPassword(pw, config.passwordHash))
    ) {
      return { outcome: 'reject', error: 'CLOSING_DATE_PASSWORD_INVALID' };
    }
    return { outcome: 'allow', method: 'password' };
  }
  if (truthy(headers[CLOSING_DATE_ACK_HEADER])) {
    return { outcome: 'allow', method: 'acknowledged' };
  }
  return { outcome: 'reject', error: 'CLOSING_DATE_WARNING' };
}
