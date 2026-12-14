import { UnauthorizedException } from '@nestjs/common';
import { TwoFactorChallenge } from '@/modules/Auth/two-factor/models/TwoFactorChallenge.model';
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

/**
 * Whether a sign-in challenge was issued before `validAfter`, i.e. before the
 * user's sessions were revoked. Challenge times are stored in whole seconds,
 * so this compares whole seconds, like a token without `iat_ms`: a challenge
 * issued in the same second as the revocation is not caught here, but
 * {@link invalidatePendingChallenges} already ended it.
 */
export function isChallengeRevoked(
  createdAt: Date | string | null | undefined,
  validAfter: Date | string | null | undefined,
): boolean {
  if (!validAfter) {
    return false;
  }
  const createdAtMs = createdAt ? new Date(createdAt).getTime() : NaN;

  return isTokenRevoked(
    Number.isFinite(createdAtMs) ? Math.floor(createdAtMs / 1000) : undefined,
    validAfter,
  );
}

interface ChallengeModel {
  query(trx?: any): {
    patch(values: { expiresAt: Date }): {
      where(
        column: string,
        value: number,
      ): {
        whereNull(column: string): {
          where(column: string, op: string, value: Date): PromiseLike<unknown>;
        };
      };
    };
  };
}

/**
 * Ends the user's sign-in challenges that are still pending (password given,
 * second step not finished), so a challenge started before a revocation
 * cannot be finished after it. The rows expire rather than go away: their
 * failed attempts keep counting toward the per-user lockout.
 */
export async function invalidatePendingChallenges(
  userId: number,
  at: Date,
  trx?: any,
  challengeModel: ChallengeModel = TwoFactorChallenge,
): Promise<void> {
  // A second early: expiry times are stored in whole seconds.
  const expired = new Date(at.getTime() - 1000);
  await challengeModel
    .query(trx)
    .patch({ expiresAt: expired })
    .where('userId', userId)
    .whereNull('consumedAt')
    .where('expiresAt', '>', at);
}

interface PatchableUserModel {
  query(trx?: any): {
    patch(values: { tokensValidAfter: Date }): {
      where(column: string, value: number): PromiseLike<unknown>;
    };
  };
}

/**
 * Ends every session of the user issued before now, and every sign-in
 * challenge still pending. Every revocation path calls this.
 */
export async function revokeUserTokens(
  systemUserModel: PatchableUserModel,
  userId: number,
  trx?: any,
  challengeModel?: ChallengeModel,
): Promise<Date> {
  const at = revocationTime();
  await systemUserModel
    .query(trx)
    .patch({ tokensValidAfter: at })
    .where('id', userId);
  await invalidatePendingChallenges(userId, at, trx, challengeModel);
  return at;
}
