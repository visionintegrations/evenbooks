import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { isAdmin } from '@/modules/ob/Reports/reportPermissions';
import {
  AUDIT_ACTIONS,
  AUDIT_SUBJECT,
  LIMITS,
  scheduleError,
  SETTINGS_ALLOWED_DOMAINS,
  SETTINGS_GROUP,
} from './ReportSchedules.types';
import { normalizeDomain, normalizeEmail, RecipientPolicy } from './recipients';

type AbilityLike = { can: (action: string, subject: string) => boolean };

/**
 * Evenbooks M7.4e: the recipient allow-list (Decision 2). Only an admin may change the list of external
 * domains; it starts empty, so by default schedules can only email the organization's own users.
 */
@Injectable()
export class ReportScheduleSettingsService {
  constructor(
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: () => Promise<SettingsStore>,
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    private readonly auditLog: AuditLogService,
  ) {}

  public async getAllowedDomains(): Promise<string[]> {
    const store = await this.settingsStore();
    const raw = store.get({
      group: SETTINGS_GROUP,
      key: SETTINGS_ALLOWED_DOMAINS,
    });
    let list: unknown = raw;
    if (typeof raw === 'string') {
      try {
        list = JSON.parse(raw);
      } catch {
        list = [];
      }
    }
    if (!Array.isArray(list)) return [];
    return list.map(normalizeDomain).filter((d): d is string => !!d);
  }

  public async getSettings() {
    return { allowedDomains: await this.getAllowedDomains() };
  }

  /** Admin only. Every change is audit-logged with the before and after lists. */
  public async setAllowedDomains(input: unknown, ability?: AbilityLike) {
    if (!isAdmin(ability)) {
      throw new ForbiddenException(
        'Only an admin can change the domains scheduled reports may be sent to.',
      );
    }
    if (!Array.isArray(input) || input.length > LIMITS.ALLOWED_DOMAINS) {
      throw scheduleError('ALLOWED_DOMAIN_INVALID');
    }
    const domains: string[] = [];
    for (const raw of input) {
      const domain = normalizeDomain(raw);
      if (!domain) {
        throw scheduleError('ALLOWED_DOMAIN_INVALID', {
          domain: String(raw).slice(0, 100),
        });
      }
      if (!domains.includes(domain)) domains.push(domain);
    }
    const previous = await this.getAllowedDomains();
    const store = await this.settingsStore();
    store.set({
      group: SETTINGS_GROUP,
      key: SETTINGS_ALLOWED_DOMAINS,
      value: JSON.stringify(domains),
    });
    await store.save();
    await this.auditLog.record({
      action: AUDIT_ACTIONS.ALLOWED_DOMAINS_CHANGED,
      subject: AUDIT_SUBJECT,
      metadata: { previous, allowedDomains: domains },
    });
    return { allowedDomains: domains };
  }

  /** Lower-cased emails of active users who have joined the organization. */
  public async orgEmails(): Promise<Set<string>> {
    const users = await this.tenantUserModel()
      .query()
      .where('active', true)
      .whereNotNull('inviteAcceptedAt')
      .select('email');
    return new Set(
      users.map((u) => normalizeEmail(u.email)).filter((e): e is string => !!e),
    );
  }

  public async policy(): Promise<RecipientPolicy> {
    const [orgEmails, allowedDomains] = await Promise.all([
      this.orgEmails(),
      this.getAllowedDomains(),
    ]);
    return { orgEmails, allowedDomains };
  }
}
