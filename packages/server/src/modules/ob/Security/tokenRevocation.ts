import { UnauthorizedException } from '@nestjs/common';
import { OB_SECURITY_ERRORS } from './Security.constants';

/**
 * Session revocation (Evenbooks M8a): `users.tokens_valid_after` holds a time
 * in milliseconds; a token issued before it is refused.
 *
 * New tokens carry `iat_ms`, the issue time in milliseconds, and are compared
 * exactly. Tokens issued before that claim existed carry only the JWT `iat`
 * (whole seconds) and fall back to a whole-second comparison.
 */
export const ISSUED_AT_MS_CLAIM = 'iat_ms';

export function revocationTime(nowMs: number = Date.now()): Date {
  return new Date(nowMs);
}

/**
 * Whether a token issued at `iat` (seconds) or `iatMs` (milliseconds, when
 * present) was revoked by `validAfter`.
 */
export function isTokenRevoked(
  iat: number | undefined,
  validAfter: Date | string | null | undefined,
  iatMs?: number,
): boolean {
  if (!validAfter) {
    return false;
  }
  const validAfterMs = new Date(validAfter).getTime();

  if (!Number.isFinite(validAfterMs)) {
    return false;
  }
  if (typeof iatMs === 'number' && Number.isFinite(iatMs)) {
    return iatMs < validAfterMs;
  }
  if (typeof iat !== 'number' || !Number.isFinite(iat)) {
    return true;
  }
  return iat * 1000 < Math.floor(validAfterMs / 1000) * 1000;
}

export class SessionRevokedException extends UnauthorizedException {
  constructor() {
    const message = 'This session has ended, sign in again.';
    super({
      statusCode: 401,
      error: 'Unauthorized',
      message,
      code: OB_SECURITY_ERRORS.SESSION_REVOKED,
      errors: [{ type: OB_SECURITY_ERRORS.SESSION_REVOKED, message }],
    });
  }
}

/**
 * Throws `SESSION_REVOKED` when the token was issued before the user's
 * revocation time.
 */
export function assertTokenNotRevoked(
  iat: number | undefined,
  validAfter: Date | string | null | undefined,
  iatMs?: number,
): void {
  if (isTokenRevoked(iat, validAfter, iatMs)) {
    throw new SessionRevokedException();
  }
}

interface PatchableUserModel {
  query(trx?: any): {
    patch(values: { tokensValidAfter: Date }): {
      where(column: string, value: number): PromiseLike<unknown>;
    };
  };
}

/**
 * Ends every session of the user issued before now.
 */
export async function revokeUserTokens(
  systemUserModel: PatchableUserModel,
  userId: number,
  trx?: any,
): Promise<Date> {
  const at = revocationTime();
  await systemUserModel
    .query(trx)
    .patch({ tokensValidAfter: at })
    .where('id', userId);
  return at;
}
