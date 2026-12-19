import { SystemModel } from '@/modules/System/models/SystemModel';

/** Evenbooks (system DB): a suspended company. No row = not suspended. */
export class ObTenantSuspension extends SystemModel {
  id!: number;
  tenantId!: number;
  suspendedBy!: number;
  suspendedAt!: Date;
  reason!: string;

  static get tableName() {
    return 'ob_tenant_suspensions';
  }
}
