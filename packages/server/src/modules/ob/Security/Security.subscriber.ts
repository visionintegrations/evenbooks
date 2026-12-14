import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TWO_FACTOR_FAILED_ATTEMPTS_WINDOW_SECONDS } from '@/modules/Auth/two-factor/TwoFactor.constants';
import { ObAuthEvent } from './models/ObAuthEvent.model';
import type {
  IAuthResetedPasswordEventPayload,
  IAuthSendedResetPassword,
  IAuthSignedInEventPayload,
} from '@/modules/Auth/Auth.interfaces';
import { AuthEventsService, hashEmail } from './AuthEvents.service';
import {
  OB_AUTH_EVENTS,
  ObMfaEventPayload,
  ObSigninFailedPayload,
} from './Security.constants';
import { revokeUserTokens } from './tokenRevocation';

const MFA_SIGNIN_METHODS = new Set([
  'two_factor',
  'two_factor_setup',
  'mfa',
  'mfa_setup',
]);

/**
 * Records sign-in and two-step events (Evenbooks M8a) and ends old sessions
 * after a password reset.
 *
 * Tenant tagging: company admins see only events tagged with their company.
 * A sign-in carries its company. Events about the person (failed codes,
 * lockout, recovery code, two-step on/off, password reset) are tagged with the
 * company the person signs in to (default, then legacy, then first active
 * membership), the same choice the sign-in makes. A failed password sign-in
 * stays untagged: the password was not proven.
 */
@Injectable()
export class ObSecuritySubscriber {
  constructor(
    private readonly authEvents: AuthEventsService,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(ObAuthEvent.name)
    private readonly authEventModel: typeof ObAuthEvent,
  ) {}

  @OnEvent(events.auth.signIn)
  async onSignedIn({ user, tenant, method }: IAuthSignedInEventPayload) {
    await this.authEvents.record({
      event: 'signin_succeeded',
      userId: user?.id,
      tenantId: tenant?.id,
      detail: {
        method,
        mfa: MFA_SIGNIN_METHODS.has(method),
      },
    });
  }

  @OnEvent(OB_AUTH_EVENTS.signinFailed)
  async onSigninFailed({ email, userId, reason }: ObSigninFailedPayload) {
    await this.authEvents.record({
      event: 'signin_failed',
      userId: userId ?? null,
      detail: userId ? { reason } : { reason, email_hash: hashEmail(email) },
    });
  }

  @OnEvent(OB_AUTH_EVENTS.mfaChallengeFailed)
  async onChallengeFailed({ userId, method }: ObMfaEventPayload) {
    await this.authEvents.record({
      event: 'mfa_challenge_failed',
      userId,
      tenantId: await this.authEvents.signinTenantId(userId),
      detail: method ? { method } : undefined,
    });
  }

  @OnEvent(OB_AUTH_EVENTS.mfaLockedOut)
  async onLockedOut({ userId }: ObMfaEventPayload) {
    // Once per lockout window, not on every failure while locked.
    const since = new Date(
      Date.now() - TWO_FACTOR_FAILED_ATTEMPTS_WINDOW_SECONDS * 1000,
    );
    const recent = await this.authEventModel
      .query()
      .where({ userId, event: 'mfa_locked_out' })
      .where('createdAt', '>=', since)
      .select('id')
      .first();
    if (recent) return;
    await this.authEvents.record({
      event: 'mfa_locked_out',
      userId,
      tenantId: await this.authEvents.signinTenantId(userId),
    });
  }

  @OnEvent(OB_AUTH_EVENTS.recoveryCodeUsed)
  async onRecoveryCodeUsed({ userId }: ObMfaEventPayload) {
    await this.authEvents.record({
      event: 'recovery_code_used',
      userId,
      tenantId: await this.authEvents.signinTenantId(userId),
    });
  }

  @OnEvent(OB_AUTH_EVENTS.mfaEnabled)
  async onMfaEnabled({ userId, method }: ObMfaEventPayload) {
    await this.authEvents.record({
      event: 'mfa_enabled',
      userId,
      tenantId: await this.authEvents.signinTenantId(userId),
      detail: { method: method ?? 'totp' },
    });
  }

  @OnEvent(OB_AUTH_EVENTS.mfaDisabled)
  async onMfaDisabled({ userId, method }: ObMfaEventPayload) {
    await this.authEvents.record({
      event: 'mfa_disabled',
      userId,
      tenantId: await this.authEvents.signinTenantId(userId),
      detail: { method: method ?? 'totp' },
    });
  }

  @OnEvent(events.auth.sendResetPassword)
  async onResetRequested({ user }: IAuthSendedResetPassword) {
    await this.authEvents.record({
      event: 'password_reset_requested',
      userId: user?.id,
      tenantId: user?.id ? await this.authEvents.signinTenantId(user.id) : null,
    });
  }

  /**
   * A new password ends every session issued before it.
   */
  @OnEvent(events.auth.resetPassword, { suppressErrors: false })
  async onPasswordReset({ user }: IAuthResetedPasswordEventPayload) {
    await revokeUserTokens(this.systemUserModel, user.id);
    await this.authEvents.record({
      event: 'password_reset_completed',
      userId: user.id,
      tenantId: await this.authEvents.signinTenantId(user.id),
    });
  }
}
