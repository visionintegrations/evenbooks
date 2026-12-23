import { Inject, Injectable } from '@nestjs/common';
import { I18nService } from 'nestjs-i18n';
import { AuditLog } from '../models/AuditLog.model';
import { SecurityAuditEventsService } from '@/modules/ob/AuditTrail/SecurityAuditEvents.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';

export interface AuditLogFilterOption {
  key: string;
  label: string;
}

export interface AuditLogFilterOptions {
  subjects: AuditLogFilterOption[];
  actions: AuditLogFilterOption[];
}

@Injectable()
export class GetAuditLogFilterOptionsService {
  constructor(
    @Inject(AuditLog.name)
    private readonly auditLogModel: TenantModelProxy<typeof AuditLog>,
    private readonly i18n: I18nService,
    private readonly securityEvents: SecurityAuditEventsService,
  ) {}

  /** `withSecurity`: include sign-in and security events (see `maySeeSecurityEvents`). */
  async getFilterOptions(
    withSecurity: boolean,
  ): Promise<AuditLogFilterOptions> {
    const subjectRows = await this.auditLogModel()
      .query()
      .select('subject')
      .groupBy('subject')
      .orderBy('subject', 'asc');

    const actionRows = await this.auditLogModel()
      .query()
      .select('action')
      .groupBy('action')
      .orderBy('action', 'asc');

    const security = withSecurity
      ? await this.securityEvents.usedKeys()
      : { subjects: [], actions: [] };
    const distinct = (keys: string[]) => [...new Set(keys)].filter(Boolean);

    return {
      subjects: distinct([
        ...subjectRows.map((r) => r.subject),
        ...security.subjects,
      ])
        .sort()
        .map((key) => ({
          key,
          label: this.i18n.t(`audit_log.subject.${key}`),
        })),
      actions: distinct([
        ...actionRows.map((r) => r.action),
        ...security.actions,
      ])
        .sort()
        .map((key) => ({ key, label: this.i18n.t(`audit_log.action.${key}`) })),
    };
  }
}
