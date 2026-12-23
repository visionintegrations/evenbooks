import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Knex } from 'knex';
import { Profile } from 'passport-google-oauth20';
import { SystemUser } from '@/modules/System/models/SystemUser';
import {
  onlyPendingInvites,
  withoutPendingInvites,
} from '@/modules/ob/PendingInvites/pendingInvites';
import { emailProven, isSameEmail } from '@/modules/ob/Security/emailProof';
import {
  handOverLogin,
  hasEnrolledFactor,
} from '@/modules/ob/Security/loginAccess';
import { AuthSignupService } from './AuthSignup.service';
import { UserInactiveException } from '../exceptions/UserInactive.exception';
import { InvitationPendingException } from '../exceptions/InvitationPending.exception';

/**
 * Resolves a Google OAuth profile to a system user.
 *
 * The resolution order is:
 *  1. An account already linked to the Google id. An invitation nobody accepted
 *     is no account: its link moves to the account found in step 2.
 *  2. An existing account with the same email (the Google id is linked).
 *  3. A brand new account, created with the same rules as email sign-up.
 */
@Injectable()
export class AuthGoogleSigninService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    private readonly authSignupService: AuthSignupService,
  ) {}

  /**
   * Maps the Google profile to a system user, creating one when needed.
   * @param {Profile} profile - Google profile returned by passport.
   * @returns {Promise<SystemUser>}
   */
  public async validateGoogleProfile(profile: Profile): Promise<SystemUser> {
    const googleId = profile.id;
    const primaryEmail = profile.emails?.[0];
    const email = primaryEmail?.value?.trim().toLowerCase();

    if (!googleId) {
      throw new UnauthorizedException('The Google account id is missing.');
    }
    if (!email || primaryEmail?.verified === false) {
      throw new UnauthorizedException(
        'The Google account does not expose a verified email address.',
      );
    }

    // 1. Account already linked to this Google id.
    const linkedUser = await this.systemUserModel.query().findOne({ googleId });

    const linkedInvite = linkedUser
      ? await this.findPendingInvite({ id: linkedUser.id })
      : undefined;

    if (linkedUser && !linkedInvite) {
      this.assertUserIsActive(linkedUser);
      return this.proveGoogleOnly(linkedUser, email);
    }

    // 2. Existing account with the same email: link the Google id.
    const existingUser = await this.systemUserModel
      .query()
      .findOne({ email })
      .modify(withoutPendingInvites);

    // The database takes some different mailboxes for the same.
    if (existingUser && isSameEmail(existingUser.email, email)) {
      return this.systemUserModel.transaction((trx) =>
        this.linkGoogle(
          { loginId: existingUser.id, inviteId: linkedInvite?.id },
          { googleId, email },
          trx,
        ),
      );
    }

    // Evenbooks: an invited person joins with the invitation link first.
    if (linkedInvite || (await this.findPendingInvite({ email }))) {
      throw new InvitationPendingException();
    }

    // 3. Create a new account (respecting sign-up restrictions).
    return this.authSignupService.signUpWithGoogle({
      googleId,
      email,
      firstName: profile.name?.givenName ?? '',
      lastName: profile.name?.familyName ?? '',
    });
  }

  /**
   * Links the Google id to the login with the same email. Evenbooks: Google
   * proves that email. If nothing did before, the earlier ways in end; a login
   * with a second factor is left as it is, for an operator to look at.
   */
  private async linkGoogle(
    { loginId, inviteId }: { loginId: number; inviteId?: number },
    { googleId, email }: { googleId: string; email: string },
    trx: Knex.Transaction,
  ): Promise<SystemUser> {
    // By id, the order in which every path locks logins; and checked as they
    // are by now.
    const locked = await this.systemUserModel
      .query(trx)
      .whereIn('id', inviteId ? [loginId, inviteId] : [loginId])
      .orderBy('id')
      .forUpdate();
    const login = locked.find(({ id }) => id === loginId);

    if (!login || !isSameEmail(login.email, email)) {
      throw new UnauthorizedException('This account changed, sign in again.');
    }
    this.assertUserIsActive(login);

    if (login.googleId && login.googleId !== googleId) {
      throw new UnauthorizedException(
        'This email address is linked to a different Google account.',
      );
    }
    if (!login.emailProvenAt && (await hasEnrolledFactor(login.id, trx))) {
      throw new UnauthorizedException(
        'This account cannot be linked to Google. Contact your administrator.',
      );
    }
    if (inviteId) {
      // Evenbooks: the Google id is unique, so the invitation gives it up
      // first.
      await this.systemUserModel
        .query(trx)
        .patch({ googleId: null })
        .where({ googleId })
        .modify(onlyPendingInvites);
    }
    if (!login.emailProvenAt) {
      return handOverLogin(login, { password: null, googleId }, trx);
    }
    // Google already verified the email address, so any pending email
    // confirmation is satisfied by linking the account.
    return this.systemUserModel.query(trx).patchAndFetchById(login.id, {
      googleId,
      verified: true,
      verifyToken: '',
    });
  }

  /**
   * Evenbooks: Google confirms the email of a login that has no other way in.
   * With a password as well, somebody else may have set that one.
   */
  private async proveGoogleOnly(
    user: SystemUser,
    googleEmail: string,
  ): Promise<SystemUser> {
    if (
      user.emailProvenAt ||
      user.password ||
      !isSameEmail(user.email, googleEmail)
    ) {
      return user;
    }
    const proof = emailProven();
    const proven = await this.systemUserModel
      .query()
      .where({ id: user.id, googleId: user.googleId, email: user.email })
      .where((none) => none.whereNull('password').orWhere('password', ''))
      .patch(proof);
    // Not read again: the sign-in goes on with the login as it was found, so a
    // change since then ends it.
    return proven ? Object.assign(user, proof) : user;
  }

  /**
   * Evenbooks: the row of an invitation nobody accepted, if there is one.
   */
  private async findPendingInvite(
    where: { id: number } | { email: string },
  ): Promise<SystemUser | undefined> {
    return this.systemUserModel
      .query()
      .findOne(where)
      .modify(onlyPendingInvites);
  }

  /**
   * Rejects suspended accounts.
   * @param {SystemUser} user
   */
  private assertUserIsActive(user: SystemUser): void {
    if (!user.active) {
      throw new UserInactiveException();
    }
  }
}
