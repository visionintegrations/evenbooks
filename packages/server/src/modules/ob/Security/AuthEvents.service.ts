import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService, CLS_REQ } from 'nestjs-cls';
import { createHash } from 'crypto';
import { TransactionOrKnex } from 'objection';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { ObAuthEvent } from './models/ObAuthEvent.model';
import type { ObAuthEventType } from './Security.constants';

export interface RecordAuthEventInput {
  event: ObAuthEventType;
  userId?: number | null;
  actorUserId?: number | null;
  tenantId?: number | null;
  /** Small JSON-able detail, e.g. the method. Never codes, secrets or tokens. */
  detail?: Record<string, string | number | boolean | null>;
}

const MAX_USER_AGENT = 255;
const MAX_DETAIL_VALUE = 100;

/**
 * Serialises the detail, shortening each string value first so the stored
 * text is always valid JSON.
 */
export function serializeDetail(
  detail: RecordAuthEventInput['detail'],
): string | null {
  if (!detail) return null;
  const short = Object.fromEntries(
    Object.entries(detail).map(([key, value]) => [
      key,
      typeof value === 'string' ? value.slice(0, MAX_DETAIL_VALUE) : value,
    ]),
  );
  return JSON.stringify(short);
}

/**
 * Hashes an email for a failed sign-in of an unknown account, so the event
 * links attempts on one address without storing the address.
 */
export function hashEmail(email: string): string {
  return createHash('sha256')
    .update(
      String(email ?? '')
        .trim()
        .toLowerCase(),
    )
    .digest('hex')
    .slice(0, 32);
}

/**
 * Writes `ob_auth_events` rows (Evenbooks M8a). A failed write is logged and
 * never fails the sign-in or the change it records.
 */
@Injectable()
export class AuthEventsService {
  private readonly logger = new Logger(AuthEventsService.name);

  constructor(
    @Inject(ObAuthEvent.name)
    private readonly authEventModel: typeof ObAuthEvent,
    private readonly cls: ClsService,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
  ) {}

  /**
   * The company the user signs in to, or null when they have no active one.
   */
  public async signinTenantId(userId: number): Promise<number | null> {
    try {
      const user = await this.systemUserModel.query().findById(userId);
      if (!user) return null;
      const memberships = await this.userTenantModel
        .query()
        .where('userId', userId)
        .withGraphFetched('tenant')
        .orderBy('id', 'asc');
      const active = memberships.filter((m) => m.tenant?.isActive);
      const pick =
        active.find(
          (m) => Number(m.tenantId) === Number(user.defaultTenantId),
        ) ??
        active.find((m) => Number(m.tenantId) === Number(user.tenantId)) ??
        active[0];
      return pick ? Number(pick.tenantId) : null;
    } catch {
      return null;
    }
  }

  public async record(input: RecordAuthEventInput): Promise<void> {
    try {
      await this.insert(input);
    } catch (error) {
      this.logger.error(
        `Cannot record the auth event ${input.event}: ${error?.message}`,
      );
    }
  }

  /**
   * Writes the event inside the caller's transaction; a failed write fails
   * the transaction. For changes that must not happen without their event.
   */
  public async recordInTransaction(
    input: RecordAuthEventInput,
    trx: TransactionOrKnex,
  ): Promise<void> {
    await this.insert(input, trx);
  }

  private async insert(
    input: RecordAuthEventInput,
    trx?: TransactionOrKnex,
  ): Promise<void> {
    const { ip, userAgent } = this.requestInfo();

    await this.authEventModel.query(trx).insert({
      event: input.event,
      userId: input.userId ?? null,
      actorUserId: input.actorUserId ?? null,
      tenantId: input.tenantId ?? null,
      detail: serializeDetail(input.detail),
      ip,
      userAgent,
      createdAt: new Date(),
    });
  }

  private requestInfo(): { ip: string | null; userAgent: string | null } {
    let req: any;
    try {
      req = this.cls.isActive() ? this.cls.get(CLS_REQ) : undefined;
    } catch {
      req = undefined;
    }
    const ip = req?.ip ? String(req.ip).slice(0, 64) : null;
    const rawAgent = req?.headers?.['user-agent'];
    const userAgent = rawAgent
      ? String(rawAgent).slice(0, MAX_USER_AGENT)
      : null;

    return { ip, userAgent };
  }
}
