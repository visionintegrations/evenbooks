/**
 * Evenbooks M8c: an API key acts as the user who created it, so it is only
 * accepted while that user could still sign in to the key's company.
 *
 * A key is refused when its user is inactive or is no longer a member of the
 * key's company. "Sign out everywhere" and a password reset revoke the user's
 * keys outright (`revokeUserApiKeys`). Other session endings (a password
 * change, two-step changes) leave keys alone: they belong to integrations,
 * which would otherwise break silently.
 */

export type ApiKeyRefusal = 'USER_NOT_FOUND' | 'USER_INACTIVE' | 'NOT_A_MEMBER';

export interface ApiKeyHolder {
  active?: boolean | number | null;
}

/**
 * Why the key of `user` must be refused, or `null` when it may be used.
 */
export function apiKeyRefusal(
  user: ApiKeyHolder | null | undefined,
  isMember: boolean,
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
  return null;
}

interface RevocableApiKeyModel {
  query(trx?: any): {
    patch(values: { revokedAt: Date }): {
      where(
        column: string,
        value: number,
      ): {
        whereNull(column: string): PromiseLike<unknown>;
      };
    };
  };
}

/**
 * Revokes every API key of the user that is still active, in every company.
 */
export async function revokeUserApiKeys(
  apiKeyModel: RevocableApiKeyModel,
  userId: number,
  trx?: any,
  at: Date = new Date(),
): Promise<void> {
  await apiKeyModel
    .query(trx)
    .patch({ revokedAt: at })
    .where('userId', userId)
    .whereNull('revokedAt');
}
