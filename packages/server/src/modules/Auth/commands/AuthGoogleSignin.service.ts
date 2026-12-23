import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Profile } from 'passport-google-oauth20';
import { SystemUser } from '@/modules/System/models/SystemUser';
import {
  onlyPendingInvites,
  withoutPendingInvites,
} from '@/modules/ob/PendingInvites/pendingInvites';
import { emailProven, isSameEmail } from '@/modules/ob/Security/emailProof';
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

    if (existingUser) {
      this.assertUserIsActive(existingUser);

      if (existingUser.googleId && existingUser.googleId !== googleId) {
        throw new UnauthorizedException(
          'This email address is linked to a different Google account.',
        );
      }
      // Google already verified the email address, so any pending email
      // confirmation is satisfied by linking the account.
      return this.systemUserModel.transaction(async (trx) => {
        if (linkedInvite) {
          // Evenbooks: the Google id is unique, so the invitation gives it up
          // first.
          await this.systemUserModel
            .query(trx)
            .patch({ googleId: null })
            .where({ googleId })
            .modify(onlyPendingInvites);
        }
        const linked = await this.systemUserModel
          .query(trx)
          .patchAndFetchById(existingUser.id, {
            googleId,
            verified: true,
            verifyToken: '',
          });
        return linked as SystemUser;
      });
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
    await this.systemUserModel
      .query()
      .where({ id: user.id, googleId: user.googleId, email: user.email })
      .where((none) => none.whereNull('password').orWhere('password', ''))
      .patch(emailProven());
    return this.systemUserModel.query().findById(user.id);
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
