import type { ClsService } from 'nestjs-cls';
import type { TransactionOrKnex } from 'objection';
import type { SystemUser } from '@/modules/System/models/SystemUser';
import { UserInactiveException } from '@/modules/Auth/exceptions/UserInactive.exception';
import { SessionRevokedException } from './tokenRevocation';

/**
 * Evenbooks: a login as it was when its credentials were checked. Anything that
 * gives access after that (a token, a sign-in challenge, a second factor, an
 * API key) looks at the login once more, and is refused when its access was
 * reset in between: every reset moves `tokensValidAfter`.
 */
export type CheckedLogin = Pick<SystemUser, 'id' | 'tokensValidAfter'>;

/** Where the request keeps the `tokensValidAfter` it was authenticated with. */
export const SESSION_VALID_AFTER = 'tokensValidAfter';

/** The longest wait for the clock to pass the last reset. */
const MAX_CLOCK_WAIT_MS = 1000;

export const validAfterMs = (
  value: Date | string | null | undefined,
): number | null => (value ? new Date(value).getTime() : null);

/** The login of the session or API key the request was authenticated with. */
export const sessionLogin = (cls: ClsService): CheckedLogin => ({
  id: cls.get<number>('userId'),
  tokensValidAfter: cls.get<Date | null | undefined>(SESSION_VALID_AFTER),
});

/** Whether nothing reset the access of the login since it was checked. */
export const isLoginUnchanged = (
  current: CheckedLogin | null | undefined,
  checked: CheckedLogin,
): boolean =>
  !!current &&
  validAfterMs(current.tokensValidAfter) ===
    validAfterMs(checked.tokensValidAfter);

/**
 * Refuses a login that is closed or whose access was reset since it was
 * checked. `current` has to come from a locking read: a plain one in a
 * transaction may still show the login as it was.
 */
export function assertLoginUnchanged(
  current: SystemUser | null | undefined,
  checked: CheckedLogin,
): void {
  if (!isLoginUnchanged(current, checked)) {
    throw new SessionRevokedException();
  }
  if (!current.active) {
    throw new UserInactiveException();
  }
}

/**
 * Locks the login for the rest of the transaction, so that a reset comes either
 * before this check or after what the transaction writes.
 */
export async function lockCheckedLogin(
  systemUserModel: typeof SystemUser,
  checked: CheckedLogin,
  trx: TransactionOrKnex,
): Promise<SystemUser> {
  const login = await systemUserModel
    .query(trx)
    .findById(checked.id)
    .forUpdate();

  assertLoginUnchanged(login, checked);
  return login;
}

/**
 * Checks the login once more, waiting for a reset that is under way.
 * @returns the issue time for a token. It is from before the check and a
 * millisecond early, so a reset that comes later always ends the token.
 */
export async function recheckLogin(
  systemUserModel: typeof SystemUser,
  checked: CheckedLogin,
): Promise<number> {
  const at = await timeAfter(validAfterMs(checked.tokensValidAfter) ?? 0);
  const login = await systemUserModel.query().findById(checked.id).forShare();

  assertLoginUnchanged(login, checked);
  return at - 1;
}

/**
 * The time, once it is past `validAfter`: right after somebody changed their
 * own password the clock may still show the millisecond of that change.
 */
async function timeAfter(validAfter: number): Promise<number> {
  const deadline = Date.now() + MAX_CLOCK_WAIT_MS;

  while (Date.now() <= validAfter && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return Date.now();
}
