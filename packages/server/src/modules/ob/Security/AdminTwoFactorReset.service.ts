import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { SystemUser } from '@/modules/System/models/SystemUser';
import {
  UserTenant,
  UserTenantRole,
} from '@/modules/System/models/UserTenant.model';
import { TwoFactorService } from '@/modules/Auth/two-factor/TwoFactor.service';
import { UserTwoFactor } from '@/modules/Auth/two-factor/models/UserTwoFactor.model';
import { UserWebAuthnCredential } from '@/modules/Auth/two-factor/models/UserWebAuthnCredential.model';
import { AuthEventsService } from './AuthEvents.service';
import { OB_SECURITY_ERRORS } from './Security.constants';
import { revokeUserTokens } from './tokenRevocation';
import { revokeUserApiKeys } from './apiKeyAccess';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';

export interface AdminResetInput {
  actorUserId: number;
  tenantId: number;
  targetUserId: number;
  password: string;
  code?: string;
  recoveryCode?: string;
}

/**
 * The reset rule (decision Q1): an admin may reset another user's two-step
 * only when every other active company of that user is one the admin owns.
 * Two-step belongs to the person, across all their companies, so an admin of
 * one company must not be able to weaken sign-in to a company they do not run.
 *
 * Pure, for unit tests: returns the ids of the companies that block the reset.
 */
export function companiesBlockingReset(
  targetTenantIds: number[],
  currentTenantId: number,
  actorOwnedTenantIds: number[],
): number[] {
  const owned = new Set(actorOwnedTenantIds);
  return targetTenantIds.filter(
    (tenantId) => tenantId !== currentTenantId && !owned.has(tenantId),
  );
}

const ROLE_RANK: Record<UserTenantRole, number> = { owner: 2, member: 1 };

/**
 * True when the target's company role ranks above the actor's (e.g. a member
 * with admin rights must not reset the company owner). Pure, for unit tests.
 */
export function outranks(
  targetRole: UserTenantRole | undefined,
  actorRole: UserTenantRole | undefined,
): boolean {
  return (
    (ROLE_RANK[targetRole ?? 'member'] ?? 1) >
    (ROLE_RANK[actorRole ?? 'member'] ?? 1)
  );
}

/**
 * Evenbooks M8a: an administrator turns two-step off for another member, e.g.
 * after a lost phone. The member sets it up again at the next sign-in when
 * the company requires it.
 */
@Injectable()
export class AdminTwoFactorResetService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(UserTwoFactor.name)
    private readonly userTwoFactorModel: typeof UserTwoFactor,
    @Inject(UserWebAuthnCredential.name)
    private readonly webAuthnCredentialModel: typeof UserWebAuthnCredential,
    private readonly twoFactorService: TwoFactorService,
    private readonly authEvents: AuthEventsService,
    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,
  ) {}

  public async reset(input: AdminResetInput): Promise<{ reset: true }> {
    const { actorUserId, tenantId, targetUserId } = input;

    if (actorUserId === targetUserId) {
      throw new ServiceError(
        OB_SECURITY_ERRORS.RESET_SELF,
        'Use your own sign-in and security settings to change your two-step verification.',
      );
    }
    const targetMemberships = await this.activeMemberships(targetUserId);

    if (!targetMemberships.includes(tenantId)) {
      throw new ServiceError(
        OB_SECURITY_ERRORS.USER_NOT_FOUND,
        'The user is not a member of this company.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    await this.assertReauthenticated(input);

    // A member cannot reset someone who outranks them in this company: the
    // company owner's two-step is changed only by the owner (self flows).
    const roles = await this.rolesIn(tenantId, [actorUserId, targetUserId]);
    if (outranks(roles.get(targetUserId), roles.get(actorUserId))) {
      throw new ServiceError(
        OB_SECURITY_ERRORS.RESET_NOT_ALLOWED,
        'You cannot reset two-step verification for this user.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }

    const actorOwned = await this.userTenantModel
      .query()
      .where({ userId: actorUserId, role: 'owner' })
      .select('tenantId');
    const blocking = companiesBlockingReset(
      targetMemberships,
      tenantId,
      actorOwned.map((row) => Number(row.tenantId)),
    );
    if (blocking.length > 0) {
      throw new ServiceError(
        OB_SECURITY_ERRORS.RESET_OTHER_COMPANY,
        'This user also belongs to a company you do not run, so you cannot reset their two-step verification. They can sign in with a recovery code instead.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }
    // One transaction: the factors go, the sessions end and the event is
    // written together, or nothing changes.
    await this.systemUserModel.transaction(async (trx) => {
      await this.twoFactorService.removeAll(targetUserId, trx);
      await this.webAuthnCredentialModel
        .query(trx)
        .where('userId', targetUserId)
        .delete();
      // Ends the pending sign-in challenges too; the rows expire rather than
      // go away, so their failed attempts keep counting toward the lockout.
      await revokeUserTokens(this.systemUserModel, targetUserId, trx);
      // Evenbooks M8c: the reset also revokes the user's API keys.
      await revokeUserApiKeys(this.apiKeyModel, targetUserId, trx);
      await this.authEvents.recordInTransaction(
        {
          event: 'mfa_reset_by_admin',
          userId: targetUserId,
          actorUserId,
          tenantId,
        },
        trx,
      );
    });
    return { reset: true };
  }

  private async rolesIn(
    tenantId: number,
    userIds: number[],
  ): Promise<Map<number, UserTenantRole>> {
    const rows = await this.userTenantModel
      .query()
      .where('tenantId', tenantId)
      .whereIn('userId', userIds)
      .select('userId', 'role');
    return new Map(rows.map((row) => [Number(row.userId), row.role]));
  }

  private async activeMemberships(userId: number): Promise<number[]> {
    const memberships = await this.userTenantModel
      .query()
      .where('userId', userId)
      .withGraphFetched('tenant');

    return memberships
      .filter((membership) => membership.tenant?.isActive)
      .map((membership) => Number(membership.tenantId));
  }

  /**
   * The actor re-enters their password, plus a code when they use two-step.
   */
  private async assertReauthenticated(input: AdminResetInput): Promise<void> {
    const actor = await this.systemUserModel
      .query()
      .findById(input.actorUserId);
    const passwordValid =
      !!actor?.password &&
      !!input.password &&
      (await actor.checkPassword(input.password));

    let factorValid = passwordValid;

    if (passwordValid) {
      const totp = await this.userTwoFactorModel
        .query()
        .findById(input.actorUserId);
      const hasWebAuthn = !!(await this.webAuthnCredentialModel
        .query()
        .where('userId', input.actorUserId)
        .select('id')
        .first());

      if (totp?.isEnabled) {
        factorValid = await this.twoFactorService.verifySecondFactor(
          input.actorUserId,
          { code: input.code, recoveryCode: input.recoveryCode },
        );
      } else if (hasWebAuthn) {
        factorValid = await this.twoFactorService.consumeRecoveryCode(
          input.actorUserId,
          input.recoveryCode,
        );
      }
    }
    if (!factorValid) {
      throw new ServiceError(
        OB_SECURITY_ERRORS.REAUTH_FAILED,
        'The password or the code is not correct.',
        null,
        HttpStatus.UNAUTHORIZED,
      );
    }
  }
}
