import { Inject, Injectable } from '@nestjs/common';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { UserTwoFactor } from '@/modules/Auth/two-factor/models/UserTwoFactor.model';
import { UserTwoFactorRecoveryCode } from '@/modules/Auth/two-factor/models/UserTwoFactorRecoveryCode.model';
import { UserWebAuthnCredential } from '@/modules/Auth/two-factor/models/UserWebAuthnCredential.model';
import { ObAuthEvent } from './models/ObAuthEvent.model';
import { AuthEventsQueryDto } from './dtos/Security.dto';

export interface MemberSecurityRow {
  userId: number;
  email: string;
  firstName: string;
  lastName: string;
  twoFactorEnabled: boolean;
  methods: string[];
  recoveryCodesRemaining: number;
  lastSignInAt: Date | null;
}

const parseDetail = (detail: string | null) => {
  if (!detail) return null;
  try {
    return JSON.parse(detail);
  } catch {
    return null;
  }
};

/**
 * Read side of Evenbooks M8a: the members' two-step status and the auth
 * events of the current company's members. Counts only, never secrets.
 */
@Injectable()
export class SecurityQueriesService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(UserTwoFactor.name)
    private readonly userTwoFactorModel: typeof UserTwoFactor,
    @Inject(UserTwoFactorRecoveryCode.name)
    private readonly recoveryCodeModel: typeof UserTwoFactorRecoveryCode,
    @Inject(UserWebAuthnCredential.name)
    private readonly webAuthnCredentialModel: typeof UserWebAuthnCredential,
    @Inject(ObAuthEvent.name)
    private readonly authEventModel: typeof ObAuthEvent,
  ) {}

  private async memberIds(tenantId: number): Promise<number[]> {
    const rows = await this.userTenantModel
      .query()
      .where('tenantId', tenantId)
      .select('userId');
    return rows.map((row) => Number(row.userId));
  }

  public async listMembers(tenantId: number): Promise<MemberSecurityRow[]> {
    const ids = await this.memberIds(tenantId);
    if (ids.length === 0) return [];

    const users = await this.systemUserModel
      .query()
      .whereIn('id', ids)
      .select('id', 'email', 'firstName', 'lastName')
      .orderBy('id');
    const totp = await this.userTwoFactorModel
      .query()
      .whereIn('userId', ids)
      .whereNotNull('enabledAt')
      .select('userId');
    const webauthn = (await this.webAuthnCredentialModel
      .query()
      .whereIn('userId', ids)
      .groupBy('userId')
      .select('userId')) as unknown as Array<{ userId: number }>;
    const codes = (await this.recoveryCodeModel
      .query()
      .whereIn('userId', ids)
      .whereNull('usedAt')
      .groupBy('userId')
      .select('userId')
      .count('id as count')) as unknown as Array<{
      userId: number;
      count: number | string;
    }>;
    const signins = (await this.authEventModel
      .query()
      .whereIn('userId', ids)
      .where('event', 'signin_succeeded')
      .groupBy('userId')
      .select('userId')
      .max('createdAt as lastAt')) as unknown as Array<{
      userId: number;
      lastAt: Date | string | null;
    }>;

    const totpSet = new Set(totp.map((row) => Number(row.userId)));
    const webauthnSet = new Set(webauthn.map((row) => Number(row.userId)));
    const codeCount = new Map(
      codes.map((row) => [Number(row.userId), Number(row.count)]),
    );
    const lastSignin = new Map(
      signins.map((row) => [Number(row.userId), row.lastAt]),
    );

    return users.map((user) => {
      const methods = [
        ...(totpSet.has(user.id) ? ['totp'] : []),
        ...(webauthnSet.has(user.id) ? ['webauthn'] : []),
      ];
      const lastAt = lastSignin.get(user.id);
      return {
        userId: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        twoFactorEnabled: methods.length > 0,
        methods,
        recoveryCodesRemaining: codeCount.get(user.id) ?? 0,
        lastSignInAt: lastAt ? new Date(lastAt) : null,
      };
    });
  }

  public async listEvents(tenantId: number, query: AuthEventsQueryDto) {
    const ids = await this.memberIds(tenantId);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;

    const base = () => {
      const builder = this.authEventModel.query().where((scope) => {
        scope.where('tenantId', tenantId);
        if (ids.length > 0) {
          scope.orWhere((own) =>
            own.whereNull('tenantId').whereIn('userId', ids),
          );
        }
      });
      if (query.userId) builder.where('userId', query.userId);
      if (query.from) builder.where('createdAt', '>=', new Date(query.from));
      if (query.to) builder.where('createdAt', '<', new Date(query.to));
      return builder;
    };
    const totalRow = (await base().count('id as count').first()) as unknown as
      | { count: number | string }
      | undefined;
    const rows = await base()
      .orderBy('id', 'desc')
      .offset((page - 1) * pageSize)
      .limit(pageSize);

    return {
      events: rows.map((row) => ({
        id: Number(row.id),
        event: row.event,
        userId: row.userId,
        actorUserId: row.actorUserId,
        tenantId: row.tenantId,
        detail: parseDetail(row.detail),
        ip: row.ip,
        userAgent: row.userAgent,
        createdAt: row.createdAt,
      })),
      pagination: { page, pageSize, total: Number(totalRow?.count ?? 0) },
    };
  }
}
