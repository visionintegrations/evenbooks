import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { MemberAccessService } from './MemberAccess.service';

/** Evenbooks: whether somebody can really work in a company. */
@Injectable()
export class UsableCompanyService {
  private readonly logger = new Logger(UsableCompanyService.name);

  constructor(
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    private readonly suspensions: TenantSuspensionService,
    private readonly memberAccess: MemberAccessService,
  ) {}

  /**
   * The company is set up, not closed, suspended or being deleted, and has the
   * person as an active member. One that can't be read is not usable.
   */
  async isUsable(
    userId: number,
    company: TenantModel,
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    if (!company.isActive || !company.isReady) return false;

    const tenantId = Number(company.id);
    const membership = await this.userTenantModel
      .query(trx)
      .select('id')
      .findOne({ userId, tenantId });
    if (!membership) return false;

    const suspended = await this.suspensions.findSuspendedIds([tenantId], trx);
    if (suspended.has(tenantId)) return false;
    try {
      return await this.memberAccess.isActiveMember(userId, company);
    } catch (error) {
      this.logger.error(
        `Could not read the access to company ${tenantId}: ${(error as Error)?.message}`,
      );
      return false;
    }
  }
}
