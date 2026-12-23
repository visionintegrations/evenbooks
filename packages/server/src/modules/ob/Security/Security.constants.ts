/**
 * Evenbooks M8a: sign-in security. See docs/evenbooks/design/m8-security-mfa.md.
 */

/**
 * Event names emitted by the engine's auth services and recorded by
 * `ObSecuritySubscriber` (the engine's own `events.auth.*` names are used where
 * they exist).
 */
export const OB_AUTH_EVENTS = {
  signinFailed: 'ob.auth.signinFailed',
  mfaEnabled: 'ob.auth.mfaEnabled',
  mfaDisabled: 'ob.auth.mfaDisabled',
  mfaChallengeFailed: 'ob.auth.mfaChallengeFailed',
  mfaLockedOut: 'ob.auth.mfaLockedOut',
  recoveryCodeUsed: 'ob.auth.recoveryCodeUsed',
} as const;

/**
 * Values of `ob_auth_events.event`.
 */
export type ObAuthEventType =
  | 'signin_succeeded'
  | 'signin_failed'
  | 'mfa_challenge_failed'
  | 'mfa_locked_out'
  | 'mfa_enabled'
  | 'mfa_disabled'
  | 'mfa_reset_by_admin'
  | 'recovery_code_used'
  | 'password_reset_requested'
  | 'password_reset_completed'
  | 'sessions_revoked'
  // Evenbooks M8 P5a (Core, additive; approved by Banking): member and role
  // management and the change of your own password. See
  // docs/evenbooks/design/m8-p5-users-profile.md §Audit events.
  | 'user_invited'
  // Put in the company by the system admin, without an invitation.
  | 'user_added'
  | 'user_invite_resent'
  | 'user_invite_cancelled'
  | 'user_role_changed'
  | 'user_deleted'
  | 'user_deactivated'
  | 'user_activated'
  | 'role_created'
  | 'role_edited'
  | 'role_deleted'
  | 'password_changed';

export const OB_SECURITY_ERRORS = {
  RESET_OTHER_COMPANY: 'TWO_FACTOR_RESET_OTHER_COMPANY',
  RESET_SELF: 'TWO_FACTOR_RESET_SELF',
  RESET_NOT_ALLOWED: 'TWO_FACTOR_RESET_NOT_ALLOWED',
  REQUIRED_BY_ORGANIZATION: 'TWO_FACTOR_REQUIRED_BY_ORGANIZATION',
  REAUTH_FAILED: 'REAUTH_FAILED',
  SESSION_REVOKED: 'SESSION_REVOKED',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
} as const;

/** Emitted once a change to what somebody may open is committed. */
export const LOGIN_ACCESS_CHANGED_EVENT = 'ob.login.access_changed';

export interface LoginAccessChangedPayload {
  userId: number;
}

export interface ObSigninFailedPayload {
  email: string;
  userId?: number | null;
  reason: 'credentials' | 'inactive';
}

export interface ObMfaEventPayload {
  userId: number;
  /** The method that was used or failed, e.g. totp, recovery_code. */
  method?: string;
}
