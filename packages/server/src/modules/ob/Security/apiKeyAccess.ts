/**
 * Evenbooks M8c: an API key acts as the user who created it, so it is only
 * accepted while that user could still sign in to the key's company.
 *
 * A key is refused when its user is inactive, is no longer a member of the
 * key's company, or had their sessions ended (`users.tokens_valid_after`,
 * set by "sign out everywhere", a password reset and the other revocation
 * paths) after the key was created.
 */

export type ApiKeyRefusal =
  | 'USER_NOT_FOUND'
  | 'USER_INACTIVE'
  | 'NOT_A_MEMBER'
  | 'SESSIONS_ENDED';

export interface ApiKeyHolder {
  active?: boolean | number | null;
  tokensValidAfter?: Date | string | null;
}

/**
 * Whether a key created at `createdAt` was created before the user's sessions
 * were ended at `validAfter`.
 *
 * `api_keys.created_at` is stored in whole seconds and the database may round
 * up, so a key stored in the second right after the revocation second is
 * treated as created before it. That errs on refusing: the user creates a new
 * key once signed in again.
 */
export function isApiKeyCreatedBeforeRevocation(
  createdAt: Date | string | null | undefined,
  validAfter: Date | string | null | undefined,
): boolean {
  if (!validAfter) {
    return false;
  }
  const validAfterMs = new Date(validAfter).getTime();

  if (!Number.isFinite(validAfterMs)) {
    return false;
  }
  const createdAtMs = createdAt ? new Date(createdAt).getTime() : NaN;

  if (!Number.isFinite(createdAtMs)) {
    return true;
  }
  const lastRefusedMs = Math.floor(validAfterMs / 1000) * 1000 + 1000;
  return createdAtMs <= lastRefusedMs;
}

/**
 * Why the key of `user` must be refused, or `null` when it may be used.
 */
export function apiKeyRefusal(
  user: ApiKeyHolder | null | undefined,
  isMember: boolean,
  keyCreatedAt: Date | string | null | undefined,
): ApiKeyRefusal | null {
  if (!user) {
    return 'USER_NOT_FOUND';
  }
  if (!user.active) {
    return 'USER_INACTIVE';
  }
  if (!isMember) {
    return 'NOT_A_MEMBER';
  }
  if (isApiKeyCreatedBeforeRevocation(keyCreatedAt, user.tokensValidAfter)) {
    return 'SESSIONS_ENDED';
  }
  return null;
}
