import { Inject, Injectable } from '@nestjs/common';
import { ObAuthEvent } from '@/modules/ob/Security/models/ObAuthEvent.model';
import { TenantMetadata } from '@/modules/System/models/TenantMetadataModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { PlanSubscription } from '@/modules/Subscription/models/PlanSubscription';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import {
  HeldWebhookCounts,
  HeldWebhooksService,
} from '@/modules/ob/TenantSuspension/HeldWebhooks.service';
import {
  TenantSuspension,
  TenantSuspensionService,
} from '@/modules/ob/TenantSuspension/TenantSuspension.service';

export type SystemCompanyState =
  | 'active'
  | 'inactive'
  | 'deleting'
  | 'building'
  | 'not_set_up';

export interface SystemCompany {
  id: number;
  name: string | null;
  createdAt: Date | null;
  memberCount: number;
  lastSignInAt: Date | null;
  state: SystemCompanyState;
  /** Set while the operator has the company suspended, whatever its state. */
  suspension: TenantSuspension | null;
  /** Provider events that are not applied yet: how many, never what they say. */
  heldEvents: HeldWebhookCounts;
}

export const companyState = (tenant: TenantModel): SystemCompanyState => {
  if (tenant.isDeleting) return 'deleting';
  if (tenant.isInactive) return 'inactive';
  if (tenant.isReady) return 'active';
  return tenant.isBuildRunning ? 'building' : 'not_set_up';
};

const asDate = (value: unknown): Date | null => {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value as string);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * The creation date of a company. A company made by sign-up has no date of
 * its own, so use the earliest date the system database holds for it (its
 * membership rows, its users and its first subscription) and give up with null if there is none.
 */
export const companyCreatedAt = (...candidates: unknown[]): Date | null => {
  const dates = candidates
    .map(asDate)
    .filter((date): date is Date => date !== null);
  if (!dates.length) return null;
  return dates.reduce((first, date) => (date < first ? date : first));
};

/**
 * The companies of this installation, from the system DB only. Never opens a
 * company's own database, and names every returned field.
 */
@Injectable()
export class SystemCompaniesService {
  constructor(
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    @Inject(TenantMetadata.name)
    private readonly metadataModel: typeof TenantMetadata,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(ObAuthEvent.name)
    private readonly authEventModel: typeof ObAuthEvent,
    @Inject(SystemUser.name)
    private readonly userModel: typeof SystemUser,
    @Inject(PlanSubscription.name)
    private readonly subscriptionModel: typeof PlanSubscription,
    private readonly suspensions: TenantSuspensionService,
    private readonly heldWebhooks: HeldWebhooksService,
  ) {}

  async list(): Promise<SystemCompany[]> {
    const [
      tenants,
      names,
      members,
      signIns,
      userDates,
      planDates,
      suspensionOf,
      heldEventsOf,
    ] = await Promise.all([
      this.tenantModel
        .query()
        .select(
          'id',
          'createdAt',
          'initializedAt',
          'seededAt',
          'buildJobId',
          'isDeleting',
          'isInactive',
        )
        .orderBy('id', 'asc'),
      this.metadataModel.query().select('tenantId', 'name'),
      this.userTenantModel
        .query()
        .select('tenantId')
        .count('id as total')
        .min('createdAt as firstAt')
        .groupBy('tenantId'),
      this.authEventModel
        .query()
        .select('tenantId')
        .max('createdAt as lastAt')
        .where('event', 'signin_succeeded')
        .whereNotNull('tenantId')
        .groupBy('tenantId'),
      this.userModel
        .query()
        .select('tenantId')
        .min('createdAt as firstAt')
        .whereNotNull('tenantId')
        .groupBy('tenantId'),
      this.subscriptionModel
        .query()
        .select('tenantId')
        .min('createdAt as firstAt')
        .whereNotNull('tenantId')
        .groupBy('tenantId'),
      this.suspensions.findAll(),
      this.heldWebhooks.countByTenant(),
    ]);
    const byTenant = <T>(rows: any[], value: (row: any) => T) =>
      new Map<number, T>(rows.map((row) => [Number(row.tenantId), value(row)]));

    const nameOf = byTenant<string>(names, (row) => row.name);
    const membersOf = byTenant<number>(members, (row) => Number(row.total));
    const memberSinceOf = byTenant<unknown>(members, (row) => row.firstAt);
    const userSinceOf = byTenant<unknown>(userDates, (row) => row.firstAt);
    const planSinceOf = byTenant<unknown>(planDates, (row) => row.firstAt);
    const lastSignInOf = byTenant<Date>(signIns, (row) => row.lastAt);

    return tenants.map((tenant: any) => {
      const id = Number(tenant.id);
      return {
        id,
        name: nameOf.get(id) ?? null,
        createdAt: companyCreatedAt(
          tenant.createdAt,
          memberSinceOf.get(id),
          userSinceOf.get(id),
          planSinceOf.get(id),
        ),
        memberCount: membersOf.get(id) ?? 0,
        lastSignInAt: lastSignInOf.get(id) ?? null,
        state: companyState(tenant),
        suspension: suspensionOf.get(id) ?? null,
        heldEvents: heldEventsOf.get(id) ?? { waiting: 0, failed: 0 },
      };
    });
  }
}
