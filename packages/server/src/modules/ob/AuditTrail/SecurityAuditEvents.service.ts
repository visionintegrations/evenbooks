import { Inject, Injectable } from '@nestjs/common';
import { I18nService } from 'nestjs-i18n';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { ObAuthEvent } from '@/modules/ob/Security/models/ObAuthEvent.model';
import {
  AuditLogKey,
  MEMBER_EVENTS,
  SECURITY_AUDIT_EVENTS,
  matchingSecurityEvents,
  securityEventUserId,
  tenantUserIdOf,
  visibleSecurityDetail,
} from './SecurityAuditEvents';

export interface SecurityAuditFilter {
  subject?: string[];
  action?: string[];
  userId?: number;
  /** `YYYY-MM-DD HH:mm:ss`, inclusive. */
  from?: string;
  to?: string;
}

/**
 * The sign-in and security events (system DB) that the current company's
 * audit log may show.
 *
 * An event belongs to the company when it is tagged with it. An untagged event
 * (a failed sign-in: the password was not proven, so no company was entered)
 * is shown only when the person has never belonged anywhere else, as far as
 * the records show: this is the company their account was made in, it is their
 * only membership and default, and no event of theirs is tagged with another
 * company. An untagged event without a known user is never shown.
 */
@Injectable()
export class SecurityAuditEventsService {
  constructor(
    @Inject(ObAuthEvent.name)
    private readonly authEventModel: typeof ObAuthEvent,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    private readonly tenancyContext: TenancyContext,
    private readonly i18n: I18nService,
  ) {}

  /** The people whose untagged events this company may see. */
  private async soleCompanyUserIds(tenantId: number): Promise<number[]> {
    const members = await this.userTenantModel
      .query()
      .where('tenantId', tenantId)
      .select('userId');
    const memberIds = members.map((row) => Number(row.userId));
    if (!memberIds.length) return [];

    const [users, otherMemberships, otherEvents] = await Promise.all([
      this.systemUserModel
        .query()
        .whereIn('id', memberIds)
        .where('tenantId', tenantId)
        .where((q) =>
          q.whereNull('defaultTenantId').orWhere('defaultTenantId', tenantId),
        )
        .select('id'),
      this.userTenantModel
        .query()
        .whereIn('userId', memberIds)
        .whereNot('tenantId', tenantId)
        .distinct('userId'),
      this.authEventModel
        .query()
        .whereIn('userId', memberIds)
        .whereNotNull('tenantId')
        .whereNot('tenantId', tenantId)
        .distinct('userId'),
    ]);
    const elsewhere = new Set(
      [...otherMemberships, ...otherEvents].map((row) => Number(row.userId)),
    );
    return users
      .map((user) => Number(user.id))
      .filter((id) => !elsewhere.has(id));
  }

  /**
   * A query builder factory for the events this company may see, or null when
   * no event can match the filter.
   */
  private async visible(filter: SecurityAuditFilter) {
    const events = matchingSecurityEvents(filter);
    if (!events.length) return null;

    const tenant = await this.tenancyContext.getTenant();
    if (!tenant?.id) return null;
    const tenantId = Number(tenant.id);
    const soleIds = await this.soleCompanyUserIds(tenantId);

    return () => {
      const query = this.authEventModel
        .query()
        .whereIn('event', events)
        .where((q) => {
          q.where('tenantId', tenantId);
          if (soleIds.length) {
            q.orWhere((untagged) =>
              untagged.whereNull('tenantId').whereIn('userId', soleIds),
            );
          }
        });
      const { userId } = filter;
      if (userId != null) {
        // The same person as `securityEventUserId`.
        query.where((q) =>
          q
            .where('actorUserId', userId)
            .orWhere((self) =>
              self
                .whereNull('actorUserId')
                .where('userId', userId)
                .whereNotIn('event', MEMBER_EVENTS),
            ),
        );
      }
      if (filter.from) query.where('createdAt', '>=', filter.from);
      if (filter.to) query.where('createdAt', '<=', filter.to);
      return query;
    };
  }

  /** The number of matching events and the keys of the newest `take`. */
  public async newestKeys(
    filter: SecurityAuditFilter,
    take: number,
  ): Promise<{ total: number; keys: AuditLogKey[] }> {
    const visible = await this.visible(filter);
    if (!visible) return { total: 0, keys: [] };

    const [total, rows] = await Promise.all([
      visible().resultSize(),
      visible()
        .select('id', 'createdAt')
        .orderBy([
          { column: 'createdAt', order: 'desc' },
          { column: 'id', order: 'desc' },
        ])
        .limit(take),
    ]);
    return {
      total,
      keys: rows.map((row) => ({
        source: 'security',
        id: Number(row.id),
        createdAt: row.createdAt,
      })),
    };
  }

  /** The audit log rows of the given events, by id. */
  public async rowsById(ids: number[]) {
    const visible = ids.length ? await this.visible({}) : null;
    const events = visible ? await visible().whereIn('id', ids) : [];
    const [people, invitees] = await Promise.all([
      this.companyUsers(
        'systemUserId',
        events.flatMap((event) => [event.userId, event.actorUserId]),
      ),
      // An invited person has no system user yet, only a row in the company.
      this.companyUsers(
        'id',
        events
          .filter((event) => event.userId == null)
          .map((event) => tenantUserIdOf(event.detail)),
      ),
    ]);

    return new Map(
      events.map((event) => {
        const entry = SECURITY_AUDIT_EVENTS[event.event];
        const userId = securityEventUserId(event);
        const target =
          event.userId != null
            ? people.get(Number(event.userId))
            : invitees.get(tenantUserIdOf(event.detail));
        const summary = entry.aboutMember
          ? // An invited person has no name yet.
            [target?.firstName, target?.lastName].filter(Boolean).join(' ') ||
            target?.email ||
            this.i18n.t('audit_log.actor.removed')
          : '';
        return [
          Number(event.id),
          {
            id: Number(event.id),
            userId,
            tenantUser: userId != null ? people.get(Number(userId)) : undefined,
            action: entry.action,
            subject: entry.subject,
            subjectId: null,
            metadata: visibleSecurityDetail(event.detail),
            summary: String(summary),
            ip: event.ip,
            createdAt: event.createdAt,
          },
        ] as const;
      }),
    );
  }

  /** The subject and action keys of the events this company may see. */
  public async usedKeys(): Promise<{ subjects: string[]; actions: string[] }> {
    const visible = await this.visible({});
    const rows = visible ? await visible().distinct('event') : [];
    const used = rows.map((row) => SECURITY_AUDIT_EVENTS[row.event]);
    return {
      subjects: used.map((entry) => entry.subject),
      actions: used.map((entry) => entry.action),
    };
  }

  /**
   * People of this company by system user id or by their id in the company. Only the company's own user
   * list is read, so a name from outside the company never shows.
   */
  private async companyUsers(
    key: 'systemUserId' | 'id',
    ids: Array<number | null>,
  ): Promise<Map<number, TenantUser>> {
    const wanted = [...new Set(ids.filter((id) => id != null).map(Number))];
    if (!wanted.length) return new Map();
    const users = await this.tenantUserModel().query().whereIn(key, wanted);
    return new Map(users.map((user) => [Number(user[key]), user]));
  }
}
