import { Inject, Injectable } from '@nestjs/common';
import { ObAuthEvent } from '@/modules/ob/Security/models/ObAuthEvent.model';
import { TenantMetadata } from '@/modules/System/models/TenantMetadataModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';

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
}

const companyState = (tenant: TenantModel): SystemCompanyState => {
  if (tenant.isDeleting) return 'deleting';
  if (tenant.isInactive) return 'inactive';
  if (tenant.isReady) return 'active';
  return tenant.isBuildRunning ? 'building' : 'not_set_up';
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
  ) {}

  async list(): Promise<SystemCompany[]> {
    const [tenants, names, members, signIns] = await Promise.all([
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
        .groupBy('tenantId'),
      this.authEventModel
        .query()
        .select('tenantId')
        .max('createdAt as lastAt')
        .where('event', 'signin_succeeded')
        .whereNotNull('tenantId')
        .groupBy('tenantId'),
    ]);
    const byTenant = <T>(rows: any[], value: (row: any) => T) =>
      new Map<number, T>(rows.map((row) => [Number(row.tenantId), value(row)]));

    const nameOf = byTenant<string>(names, (row) => row.name);
    const membersOf = byTenant<number>(members, (row) => Number(row.total));
    const lastSignInOf = byTenant<Date>(signIns, (row) => row.lastAt);

    return tenants.map((tenant: any) => {
      const id = Number(tenant.id);
      return {
        id,
        name: nameOf.get(id) ?? null,
        createdAt: tenant.createdAt ?? null,
        memberCount: membersOf.get(id) ?? 0,
        lastSignInAt: lastSignInOf.get(id) ?? null,
        state: companyState(tenant),
      };
    });
  }
}
