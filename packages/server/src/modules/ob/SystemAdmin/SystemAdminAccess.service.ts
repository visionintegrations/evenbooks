import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import type { JwtPayload } from '@/modules/Auth/Auth.interfaces';
import { getAuthApiKey } from '@/modules/Auth/Auth.utils';
import { MfaMethodRegistry } from '@/modules/Auth/two-factor/methods/MfaMethodRegistry.service';
import { UserTwoFactor } from '@/modules/Auth/two-factor/models/UserTwoFactor.model';
import { UserWebAuthnCredential } from '@/modules/Auth/two-factor/models/UserWebAuthnCredential.model';
import { isTokenRevoked } from '@/modules/ob/Security/tokenRevocation';
import { SystemUser } from '@/modules/System/models/SystemUser';
import {
  normalizeEmail,
  parseSystemAdminSettings,
  SYSTEM_ADMIN_SETTINGS,
  SystemAdminSettings,
} from './SystemAdmin.settings';
import {
  SystemAdminActor,
  SystemAdminAuditService,
  SystemAdminRefusal,
} from './SystemAdminAudit.service';

/**
 * Decides whether a request may use the system admin API. Runs before the
 * global guards (see `SystemAdminMiddleware`), so it verifies the session
 * itself, with the same rules as the HTTP and socket sign-in checks.
 */
@Injectable()
export class SystemAdminAccessService implements OnModuleInit {
  private readonly logger = new Logger(SystemAdminAccessService.name);
  private readonly admitted = new WeakMap<object, SystemAdminActor>();

  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly mfaMethods: MfaMethodRegistry,
    private readonly audit: SystemAdminAuditService,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTwoFactor.name)
    private readonly userTwoFactorModel: typeof UserTwoFactor,
    @Inject(UserWebAuthnCredential.name)
    private readonly webAuthnCredentialModel: typeof UserWebAuthnCredential,
  ) {}

  /** Tells the operator in the log why a partly configured API stays off. */
  onModuleInit() {
    const { settings, empty, malformed } = this.readSettings();

    if (settings || empty.length === SYSTEM_ADMIN_SETTINGS.length) {
      return;
    }
    this.logger.warn(
      `The system admin API is off. Empty: ${empty.join(', ') || 'none'}. Malformed: ${malformed.join(', ') || 'none'}.`,
    );
  }

  /** Whether the request is let in. Refused signed-in users are recorded. */
  async admit(req: Request): Promise<boolean> {
    const { settings } = this.readSettings();
    if (!settings) {
      return false;
    }
    const session = await this.getSession(req.headers.authorization);
    if (!session) {
      return false;
    }
    const { user, issuedAt } = session;
    const actor: SystemAdminActor = {
      userId: Number(user.id),
      email: user.email,
      ip: String(req.ip ?? ''),
    };
    const refusal = await this.findRefusal(req, settings, user, issuedAt);

    if (refusal) {
      // Not awaited: the answer does not depend on it, and it never throws.
      void this.audit.recordRefusal(actor, refusal, settings.admins);
      return false;
    }
    this.admitted.set(req, actor);
    return true;
  }

  /** The admin of a request that `admit` let in. */
  getActor(req: object): SystemAdminActor | undefined {
    return this.admitted.get(req);
  }

  private readSettings() {
    return parseSystemAdminSettings((name) => this.config.get(name));
  }

  private async findRefusal(
    req: Request,
    settings: SystemAdminSettings,
    user: SystemUser,
    issuedAt: number | undefined,
  ): Promise<SystemAdminRefusal | null> {
    if (req.headers.host?.toLowerCase() !== settings.host) {
      return 'host';
    }
    if (!settings.isAllowedIp(req.ip)) {
      return 'ip';
    }
    const email = settings.admins.get(Number(user.id));
    if (!email) {
      return 'not_listed';
    }
    if (normalizeEmail(user.email) !== email) {
      return 'email_mismatch';
    }
    if (!user.active) {
      return 'inactive';
    }
    if (!user.verified) {
      return 'unverified';
    }
    if (!(await this.mfaMethods.hasAnyEnrolled(Number(user.id)))) {
      return 'no_two_factor';
    }
    if (!(await this.isNewerThanTwoFactor(Number(user.id), issuedAt))) {
      return 'old_session';
    }
    return null;
  }

  /**
   * Whether a token issued at `issuedAt` (seconds) is from after the user's
   * first two-factor method still in use was set up. Both times are kept in
   * whole seconds, so the second of the set-up itself does not count as after:
   * signing in again gives a token that does. False when a time is missing.
   */
  private async isNewerThanTwoFactor(
    userId: number,
    issuedAt: number | undefined,
  ): Promise<boolean> {
    const app = await this.userTwoFactorModel.query().findOne({ userId });
    const keys = await this.webAuthnCredentialModel.query().where({ userId });
    const setUpAt = [
      app?.isEnabled ? app.enabledAt : null,
      ...keys.map((key) => key.createdAt),
    ]
      .map((time) => (time ? new Date(time).getTime() : NaN))
      .filter(Number.isFinite);

    return (
      setUpAt.length > 0 &&
      Number.isFinite(issuedAt) &&
      issuedAt > Math.floor(Math.min(...setUpAt) / 1000)
    );
  }

  /** A valid, unrevoked session token's user; never an API key's. */
  private async getSession(
    authorization: string | undefined,
  ): Promise<{ user: SystemUser; issuedAt: number | undefined } | null> {
    const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    if (!token || getAuthApiKey(authorization ?? '')) {
      return null;
    }
    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch {
      return null;
    }
    const userId = Number(payload.sub);
    if (
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !Number.isFinite(payload.exp)
    ) {
      return null;
    }
    const user = await this.systemUserModel.query().findById(userId);

    return user &&
      !isTokenRevoked(payload.iat, user.tokensValidAfter, payload.iat_ms)
      ? { user, issuedAt: payload.iat }
      : null;
  }
}
