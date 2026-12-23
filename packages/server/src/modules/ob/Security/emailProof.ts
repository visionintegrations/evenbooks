import { randomBytes } from 'crypto';
import { SystemUser } from '@/modules/System/models/SystemUser';

/**
 * Evenbooks: `users.email_proven_at` says that the owner of the login reads the
 * mail of its current email. `verified` doesn't: it is also set when email
 * confirmation is turned off.
 */

/** What to save on a login whose owner just proved the email. */
export const emailProven = () => ({
  emailProvenAt: new Date(),
  verified: true,
  verifyToken: '',
});

/**
 * What to save on a login when its email changes: the proof was about the old
 * one, and so is a confirmation link that is still open.
 */
export const emailChanged = (login: Pick<SystemUser, 'verifyToken'>) => ({
  emailProvenAt: null,
  ...(login.verifyToken
    ? { verifyToken: randomBytes(64).toString('hex') }
    : {}),
});

/**
 * Whether both are the same mailbox. The database also takes letters with and
 * without an accent for the same, which are different mailboxes.
 */
export const isSameEmail = (
  a: string | null | undefined,
  b: string | null | undefined,
): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();
