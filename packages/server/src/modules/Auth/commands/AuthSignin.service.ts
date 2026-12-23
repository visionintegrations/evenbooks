import { ClsService } from 'nestjs-cls';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { withoutPendingInvites } from '@/modules/ob/PendingInvites/pendingInvites';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { ModelObject } from 'objection';
import { events } from '@/common/events/events';
import {
  AuthSigninMethod,
  IAuthSignedInEventPayload,
  JwtPayload,
} from '../Auth.interfaces';
import { JWT_ISSUER, JWT_AUDIENCE } from '../Auth.constants';
import { InvalidEmailPasswordException } from '../exceptions/InvalidEmailPassword.exception';
import { UserNotFoundException } from '../exceptions/UserNotFound.exception';
import { UserInactiveException } from '../exceptions/UserInactive.exception';
import { NoActiveWorkspaceException } from '../exceptions/NoActiveWorkspace.exception';
import { AuthSigninResponseDto } from '../dtos/AuthSigninResponse.dto';
import {
  assertTokenNotRevoked,
  ISSUED_AT_MS_CLAIM,
} from '@/modules/ob/Security/tokenRevocation';
import {
  OB_AUTH_EVENTS,
  ObSigninFailedPayload,
} from '@/modules/ob/Security/Security.constants';
import {
  CheckedLogin,
  recheckLogin,
  SESSION_VALID_AFTER,
} from '@/modules/ob/Security/checkedLogin';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { MemberAccessService } from '@/modules/ob/MemberAccess/MemberAccess.service';

@Injectable()
export class AuthSigninService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    private readonly jwtService: JwtService,
    private readonly clsService: ClsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly suspensions: TenantSuspensionService,
    private readonly memberAccess: MemberAccessService,
  ) {}

  /**
   * Validates the given email and password.
   * @param {string} email - Signin email address.
   * @param {string} password - Signin password.
   * @returns {Promise<ModelObject<SystemUser>>}
   */
  async signin(
    email: string,
    password: string,
  ): Promise<ModelObject<SystemUser>> {
    let user: SystemUser;

    try {
      user = await this.systemUserModel
        .query()
        .findOne({ email })
        .modify(withoutPendingInvites)
        .throwIfNotFound();
    } catch (_err) {
      await this.emitSigninFailed({ email, reason: 'credentials' });
      throw new InvalidEmailPasswordException(email);
    }
    // Accounts created through Google (or pending invites) may not have a
    // password set yet, in which case password sign-in is not available.
    if (!user.password || !(await user.checkPassword(password))) {
      await this.emitSigninFailed({
        email,
        userId: user.id,
        reason: 'credentials',
      });
      throw new InvalidEmailPasswordException(email);
    }
    if (!user.active) {
      await this.emitSigninFailed({
        email,
        userId: user.id,
        reason: 'inactive',
      });
    }
    this.assertUserIsActive(user);
    return user;
  }

  /**
   * Verifies the given jwt payload.
   * @param {JwtPayload} payload
   * @returns {Promise<any>}
   */
  async verifyPayload(payload: JwtPayload): Promise<any> {
    if (payload.iss !== JWT_ISSUER || payload.aud !== JWT_AUDIENCE) {
      throw new UnauthorizedException('Invalid token claims.');
    }
    let user: SystemUser;
    try {
      user = await this.systemUserModel
        .query()
        .findOne({ id: Number(payload.sub) })
        .throwIfNotFound();
    } catch (_error) {
      throw new UserNotFoundException(String(payload.sub));
    }
    this.assertUserIsActive(user);
    // Evenbooks M8a: refuse tokens issued before a password reset, a two-step
    // change or "sign out everywhere".
    assertTokenNotRevoked(payload.iat, user.tokensValidAfter, payload.iat_ms);
    this.clsService.set('userId', user.id);
    this.clsService.set(SESSION_VALID_AFTER, user.tokensValidAfter);
    return payload;
  }

  /**
   * Evenbooks: a token for a login whose credentials were checked before.
   * @throws when the login was closed or its access was reset since then.
   */
  async issueToken(login: CheckedLogin, rememberMe = false): Promise<string> {
    const issuedAt = await recheckLogin(this.systemUserModel, login);
    return this.signToken(login, rememberMe, issuedAt);
  }

  /** Evenbooks M8a: recorded in `ob_auth_events`. */
  private async emitSigninFailed(payload: ObSigninFailedPayload) {
    await this.eventEmitter.emitAsync(OB_AUTH_EVENTS.signinFailed, payload);
  }

  /**
   * Resolves which tenant a user should sign in to:
   *  1. Their explicit default workspace (`defaultTenantId`).
   *  2. Their initial/legacy workspace (`tenantId`).
   *  3. The first active workspace they have a membership in.
   * Evenbooks: a company that isn't suspended, and didn't deactivate the user,
   * goes first. When there is none, the user still gets in and is told so by each request.
   * Returns null when the user has no active workspace available.
   */
  async resolveSigninTenant(user: SystemUser): Promise<TenantModel | null> {
    const memberships = await this.userTenantModel
      .query()
      .where('userId', user.id)
      .withGraphFetched('tenant')
      .orderBy('id', 'asc');

    const active = memberships
      .map((membership) => membership.tenant)
      .filter((tenant) => tenant?.isActive);
    const preferred = [user.defaultTenantId, user.tenantId]
      .map((id) => id && active.find((t) => Number(t.id) === Number(id)))
      .filter((tenant): tenant is TenantModel => !!tenant);
    const candidates = [...preferred, ...active];

    if (active.length < 2) return candidates[0] ?? null;
    const suspended = await this.suspensions.findSuspendedIds(
      active.map((tenant) => Number(tenant.id)),
    );
    const usable = active.filter(({ id }) => !suspended.has(Number(id)));
    const inactive = await this.memberAccess.findInactiveIds(user.id, usable);
    return (
      candidates.find(
        ({ id }) => !suspended.has(Number(id)) && !inactive.has(Number(id)),
      ) ?? candidates[0]
    );
  }

  /**
   * Builds the sign-in response of the given user: their workspace and a token.
   * @throws {UnauthorizedException} when the user has no active workspace.
   */
  async issueSigninResponse(
    user: SystemUser,
    rememberMe = false,
    method: AuthSigninMethod = 'password',
  ): Promise<AuthSigninResponseDto> {
    this.assertUserIsActive(user);
    const tenant = await this.resolveSigninTenant(user);

    if (!tenant) {
      throw new NoActiveWorkspaceException();
    }
    // Evenbooks: before the event, which records a sign-in that succeeded.
    const accessToken = await this.issueToken(user, rememberMe);

    // Triggers `onSignIn` event.
    await this.eventEmitter.emitAsync(events.auth.signIn, {
      user,
      tenant,
      method,
    } as IAuthSignedInEventPayload);

    return {
      accessToken,
      organizationId: tenant.organizationId,
      tenantId: tenant.id,
      userId: user.id,
    };
  }

  private assertUserIsActive(user: ModelObject<SystemUser>): void {
    if (!user.active) {
      throw new UserInactiveException();
    }
  }

  /**
   * Signs a token without looking at the login again, see `issueToken`.
   * @param {CheckedLogin} user
   * @param {boolean} rememberMe - Extends the token lifetime when the user opted to stay signed in.
   * @param {number} issuedAt - Issue time in milliseconds.
   * @returns {string}
   */
  private signToken(
    user: CheckedLogin,
    rememberMe: boolean,
    issuedAt: number,
  ): string {
    const payload = {
      sub: String(user.id),
      // Evenbooks M8a: exact issue time for session revocation.
      [ISSUED_AT_MS_CLAIM]: issuedAt,
    };
    const expiresIn = rememberMe ? '30d' : '1d';
    return this.jwtService.sign(payload, {
      expiresIn,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
  }
}
