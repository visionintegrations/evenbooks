import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { isTokenRevoked } from '@/modules/ob/Security/tokenRevocation';
import type { JwtPayload } from '../Auth.interfaces';
import { TwoFactorPolicyService } from '../two-factor/TwoFactorPolicy.service';
import { MfaMethodRegistry } from '../two-factor/methods/MfaMethodRegistry.service';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { MemberAccessService } from '@/modules/ob/MemberAccess/MemberAccess.service';

@Injectable()
export class AuthSocketAuthorizationService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    private readonly policy: TwoFactorPolicyService,
    private readonly mfaMethods: MfaMethodRegistry,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    private readonly suspensions: TenantSuspensionService,
    private readonly memberAccess: MemberAccessService,
  ) {}

  /** Evenbooks: whether the operator suspended the company. */
  async isSuspended(tenantId: number): Promise<boolean> {
    return (await this.suspensions.findSuspendedIds([tenantId])).size > 0;
  }

  /** Evenbooks: whether the login is still open. */
  async isLoginActive(userId: number): Promise<boolean> {
    const login = await this.systemUserModel
      .query()
      .select('id')
      .findOne({ id: userId, active: true });
    return !!login;
  }

  /** Verifies the dashboard session and resolves its selected workspace outside HTTP guards. */
  async authorize(token: unknown, organizationId: unknown) {
    if (
      typeof token !== 'string' ||
      typeof organizationId !== 'string' ||
      !organizationId
    ) {
      throw new UnauthorizedException();
    }
    const { sub, exp, iat, iat_ms } =
      await this.jwt.verifyAsync<JwtPayload>(token);
    const userId = Number(sub);
    if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isFinite(exp)) {
      throw new UnauthorizedException();
    }

    const membership = await this.userTenantModel
      .query()
      .joinRelated('user')
      .withGraphJoined('tenant')
      .findOne({
        'user.id': userId,
        'user.active': true,
        'user.verified': true,
        'tenant.organizationId': organizationId,
      });

    if (!membership?.tenant?.isActive) {
      throw new UnauthorizedException();
    }
    // Evenbooks: no live updates for a suspended company.
    if (await this.isSuspended(membership.tenantId)) {
      throw new UnauthorizedException();
    }
    // Evenbooks: nor for somebody this company deactivated.
    if (await this.memberAccess.isInactive(userId, membership.tenant)) {
      throw new UnauthorizedException();
    }
    // Evenbooks M8a: the same session revocation as the HTTP API.
    const user = await this.systemUserModel.query().findById(userId);
    if (!user || isTokenRevoked(iat, user.tokensValidAfter, iat_ms)) {
      throw new UnauthorizedException();
    }
    if (
      (await this.policy.isRequiredForTenant(membership.tenantId)) &&
      !(await this.mfaMethods.hasAnyEnrolled(userId))
    ) {
      throw new UnauthorizedException();
    }
    return { userId, tenantId: membership.tenantId, expiresAt: exp * 1000 };
  }
}
