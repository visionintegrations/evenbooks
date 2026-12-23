import * as moment from 'moment';
import { Knex } from 'knex';
import { ConfigService } from '@nestjs/config';
import { Inject, Injectable } from '@nestjs/common';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { withoutPendingInvites } from '@/modules/ob/PendingInvites/pendingInvites';
import { PasswordReset } from '../models/PasswordReset';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../Auth.constants';
import { hashPassword } from '../Auth.utils';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { IAuthResetedPasswordEventPayload } from '../Auth.interfaces';
import { revokeUserTokens } from '@/modules/ob/Security/tokenRevocation';
import { revokeUserApiKeys } from '@/modules/ob/Security/apiKeyAccess';
import { emailProven, isSameEmail } from '@/modules/ob/Security/emailProof';
import { ApiKeyModel } from '../models/ApiKey.model';
import { MfaMethodRegistry } from '../two-factor/methods/MfaMethodRegistry.service';

@Injectable()
export class AuthResetPasswordService {
  /**
   * @param {ConfigService} configService - Config service.
   * @param {EventEmitter2} eventEmitter - Event emitter.
   * @param {typeof SystemUser} systemUserModel
   * @param {typeof PasswordReset} passwordResetModel - Reset password model.
   */
  constructor(
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,

    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(PasswordReset.name)
    private readonly passwordResetModel: typeof PasswordReset,

    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,

    private readonly mfaMethods: MfaMethodRegistry,
  ) {}

  /**
   * Resets a user password from given token.
   * @param {string} token - Password reset token.
   * @param {string} password - New Password.
   * @return {Promise<void>}
   */
  public async resetPassword(token: string, password: string): Promise<void> {
    // Finds the password reset token.
    const tokenModel = await this.passwordResetModel
      .query()
      .findOne('token', token);

    // In case the password reset token not found throw token invalid error..
    if (!tokenModel) {
      throw new ServiceError(ERRORS.TOKEN_INVALID);
    }
    const resetPasswordSeconds = this.configService.get<number>(
      'auth.resetPasswordSeconds',
    );

    // Different between tokne creation datetime and current time.
    if (moment().diff(tokenModel.createdAt, 'seconds') > resetPasswordSeconds) {
      // Deletes the expired token by expired token email.
      await this.deletePasswordResetToken(tokenModel.email);
      throw new ServiceError(ERRORS.TOKEN_EXPIRED);
    }
    const user = await this.systemUserModel
      .query()
      .findOne({ email: tokenModel.email })
      .modify(withoutPendingInvites);

    // Evenbooks: also an invitation nobody accepted; its link sets the password.
    if (!user) {
      await this.deletePasswordResetToken(tokenModel.email);
      throw new ServiceError(ERRORS.TOKEN_INVALID);
    }
    const hashedPassword = await hashPassword(password);

    // Evenbooks M8c: consuming the token, the new password and the end of
    // every older session, pending sign-in challenge and API key are written
    // together, or not at all. Deleting the token first makes it single-use: a
    // concurrent reset with the same token deletes 0 rows and fails.
    await this.systemUserModel.transaction(async (trx) => {
      // Evenbooks: the login first, as everywhere, and as it is by now.
      const login = await this.systemUserModel
        .query(trx)
        .findById(user.id)
        .forUpdate();

      if (!isSameEmail(login?.email, user.email)) {
        throw new ServiceError(ERRORS.TOKEN_INVALID);
      }
      const deleted = await this.passwordResetModel
        .query(trx)
        .where('token', token)
        .delete();

      if (!deleted) {
        throw new ServiceError(ERRORS.TOKEN_INVALID);
      }
      await this.systemUserModel
        .query(trx)
        .findById(user.id)
        .update({
          password: hashedPassword,
          ...((await this.provesEmail(login, tokenModel.email, trx))
            ? emailProven()
            : {}),
        });
      await revokeUserTokens(this.systemUserModel, user.id, trx);
      await revokeUserApiKeys(this.apiKeyModel, user.id, trx);

      // Deletes any other outstanding reset tokens of the same email.
      await this.passwordResetModel
        .query(trx)
        .where('email', tokenModel.email)
        .delete();
    });

    // Triggers `onResetPassword` event.
    await this.eventEmitter.emitAsync(events.auth.resetPassword, {
      user,
      token,
      password,
    } as IAuthResetedPasswordEventPayload);
  }

  /**
   * Evenbooks: the reset link was mailed to the login's email. It proves the
   * email only if the new password is the one way in that is left: a reset
   * removes no second factor and no Google link.
   */
  private async provesEmail(
    login: SystemUser,
    mailedTo: string,
    trx: Knex.Transaction,
  ): Promise<boolean> {
    return (
      isSameEmail(login.email, mailedTo) &&
      !login.googleId &&
      !(await this.mfaMethods.hasAnyEnrolled(login.id, trx))
    );
  }

  /**
   * Deletes the password reset token by the given email.
   * @param {string} email
   * @returns {Promise}
   */
  private async deletePasswordResetToken(email: string) {
    return PasswordReset.query().where('email', email).delete();
  }
}
