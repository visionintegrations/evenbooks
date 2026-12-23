import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ServiceError } from '@/modules/Items/ServiceError';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { PasswordReset } from '@/modules/Auth/models/PasswordReset';
import { hashPassword } from '@/modules/Auth/Auth.utils';
import { AuthSigninService } from '@/modules/Auth/commands/AuthSignin.service';
import { MfaMethodRegistry } from '@/modules/Auth/two-factor/methods/MfaMethodRegistry.service';
import { AuthEventsService } from '../Security/AuthEvents.service';
import { revokeUserTokens } from '../Security/tokenRevocation';
import { OB_MEMBERS_ERRORS } from './Members.rules';

export interface ChangePasswordInput {
  userId: number;
  currentPassword: string;
  newPassword: string;
  /** Issue the new token with the long (30 day) lifetime. */
  rememberMe: boolean;
}

export interface ChangePasswordResult {
  changed: true;
  /** True when the person must sign in again; no token is returned then. */
  signInRequired: boolean;
  token?: string;
}

/** A token lives longer than two days only when "remember me" was chosen. */
export function isLongLivedToken(payload: { iat?: number; exp?: number }) {
  const { iat, exp } = payload ?? {};
  if (typeof iat !== 'number' || typeof exp !== 'number') return false;
  return exp - iat > 2 * 24 * 60 * 60;
}

/**
 * Evenbooks M8 P5a (E2): a signed-in user changes their own password.
 *
 * In one transaction: the new hash, the end of every older session and
 * pending two-step challenge (PR #67's `revokeUserTokens`), the user's open
 * reset links, the `password_changed` event, and the two-step lookup. API keys
 * are left alone: they belong to integrations, which would otherwise break
 * silently. Then a token issued after the revocation is returned so the
 * calling tab keeps working. When two-step is on, no token is returned and
 * `signInRequired` is true: the person signs in again with the new password
 * and second step.
 */
@Injectable()
export class ChangePasswordService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(PasswordReset.name)
    private readonly passwordResetModel: typeof PasswordReset,
    private readonly authEvents: AuthEventsService,
    private readonly moduleRef: ModuleRef,
  ) {}

  public async change(
    input: ChangePasswordInput,
  ): Promise<ChangePasswordResult> {
    const { userId, currentPassword, newPassword } = input;
    // Hashing doesn't depend on the stored row, so it runs before the lock.
    const hashed = await hashPassword(newPassword);
    const tenantId = await this.authEvents.signinTenantId(userId);

    const mfaMethods = this.moduleRef.get(MfaMethodRegistry, { strict: false });

    // The current-password check and the write are one atomic step: the user
    // row is locked (SELECT ... FOR UPDATE) before it is read, so a parallel
    // change or reset can't slip in between the check and the patch.
    const { signInRequired, revokedAt } =
      await this.systemUserModel.transaction(async (trx) => {
        const user = await this.systemUserModel
          .query(trx)
          .findById(userId)
          .forUpdate();

        // Accounts without a password (e.g. Google sign-in only) set one
        // through "Forgot password?".
        const currentValid =
          !!user?.password &&
          !!currentPassword &&
          (await user.checkPassword(currentPassword));
        if (!currentValid) {
          throw new ServiceError(
            OB_MEMBERS_ERRORS.CURRENT_PASSWORD_INVALID,
            'The current password is not correct.',
          );
        }
        if (await user.checkPassword(newPassword)) {
          throw new ServiceError(
            OB_MEMBERS_ERRORS.PASSWORD_UNCHANGED,
            'The new password must be different from the current one.',
          );
        }
        await this.systemUserModel
          .query(trx)
          .findById(userId)
          .patch({ password: hashed } as Partial<SystemUser>);
        const at = await revokeUserTokens(this.systemUserModel, userId, trx);
        await this.passwordResetModel
          .query(trx)
          .where('email', user.email)
          .delete();
        await this.authEvents.recordInTransaction(
          {
            event: 'password_changed',
            userId,
            actorUserId: userId,
            tenantId,
          },
          trx,
        );
        return {
          signInRequired: await mfaMethods.hasAnyEnrolled(userId, trx),
          revokedAt: at,
        };
      });

    if (signInRequired) {
      return { changed: true, signInRequired: true };
    }
    const signin = this.moduleRef.get(AuthSigninService, { strict: false });
    return {
      changed: true,
      signInRequired: false,
      token: await signin.issueToken(
        { id: userId, tokensValidAfter: revokedAt },
        input.rememberMe,
      ),
    };
  }
}
