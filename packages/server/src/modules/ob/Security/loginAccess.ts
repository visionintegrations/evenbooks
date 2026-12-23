import { Knex } from 'knex';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { PasswordReset } from '@/modules/Auth/models/PasswordReset';
import { UserTwoFactor } from '@/modules/Auth/two-factor/models/UserTwoFactor.model';
import { UserTwoFactorRecoveryCode } from '@/modules/Auth/two-factor/models/UserTwoFactorRecoveryCode.model';
import { UserWebAuthnCredential } from '@/modules/Auth/two-factor/models/UserWebAuthnCredential.model';
import { WebAuthnChallenge } from '@/modules/Auth/two-factor/models/WebAuthnChallenge.model';
import { revokeUserTokens } from './tokenRevocation';
import { revokeUserApiKeys } from './apiKeyAccess';
import { emailProven } from './emailProof';

/**
 * Removes every second factor of the login (authenticator app, recovery codes,
 * passkeys) and ends its sessions, pending sign-in challenges and API keys.
 * The caller's transaction makes that all or nothing.
 * @returns how many factors there were.
 */
export async function removeFactorsAndSessions(
  userId: number,
  trx: Knex.Transaction,
): Promise<number> {
  await UserTwoFactorRecoveryCode.query(trx).where('userId', userId).delete();
  await WebAuthnChallenge.query(trx).where('userId', userId).delete();
  const passkeys = await UserWebAuthnCredential.query(trx)
    .where('userId', userId)
    .delete();
  const apps = await UserTwoFactor.query(trx).where('userId', userId).delete();

  // Ends the pending sign-in challenges too; the rows expire rather than go
  // away, so their failed attempts keep counting toward the lockout.
  await revokeUserTokens(SystemUser, userId, trx);
  await revokeUserApiKeys(ApiKeyModel, userId, trx);
  return passkeys + apps;
}

/**
 * Whether the login has a second factor in use. Reads past the snapshot of the
 * transaction, so with the lock on the login held the answer is the last one.
 */
export async function hasEnrolledFactor(
  userId: number,
  trx?: Knex.Transaction,
): Promise<boolean> {
  const passkeys = UserWebAuthnCredential.query(trx).where('userId', userId);
  const apps = UserTwoFactor.query(trx).where('userId', userId);

  if ((await (trx ? passkeys.forUpdate() : passkeys)).length) return true;
  return (await (trx ? apps.forUpdate() : apps)).some((app) => app.isEnabled);
}

/**
 * Hands a login over to whoever just proved that its email is theirs: every way
 * in from before ends, and only the given ones are left.
 *
 * The caller holds the lock on the login, and checked that it has no proof yet
 * and no enrolled factor: what goes here is a setup that was never finished.
 */
export async function handOverLogin(
  login: SystemUser,
  access: { password: string | null; googleId: string | null },
  trx: Knex.Transaction,
): Promise<SystemUser> {
  await removeFactorsAndSessions(login.id, trx);
  await PasswordReset.query(trx).where('email', login.email).delete();

  return SystemUser.query(trx).patchAndFetchById(login.id, {
    ...access,
    ...emailProven(),
  });
}
