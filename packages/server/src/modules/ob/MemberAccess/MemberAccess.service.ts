import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';

export const MEMBER_INACTIVE = 'MEMBER_INACTIVE';

type Company = Pick<TenantModel, 'id' | 'organizationId' | 'isReady'>;

/**
 * Evenbooks: whether a company deactivated a member. Each company keeps that in
 * its own users table, because the account may belong to other companies too.
 */
@Injectable()
export class MemberAccessService {
  constructor(
    private readonly cls: ClsService,
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  /** Throws when it can't be read, so a caller never takes that for "no". */
  async isInactive(userId: number, company: Company): Promise<boolean> {
    // A company that is still being set up has no users table yet.
    if (!company.isReady) return false;

    // In a context of its own: the caller may be in another company, or none.
    return this.cls.run(async () => {
      this.cls.set('organizationId', company.organizationId);
      const inactive = await this.tenantUserModel()
        .query()
        .select('id')
        .findOne({ systemUserId: userId, active: false });
      return !!inactive;
    });
  }

  /** The ids of the companies that deactivated the user. */
  async findInactiveIds(
    userId: number,
    companies: Company[],
  ): Promise<Set<number>> {
    const inactive = await Promise.all(
      companies.map((company) => this.isInactive(userId, company)),
    );
    return new Set(
      companies.filter((_, i) => inactive[i]).map(({ id }) => Number(id)),
    );
  }

  async assertActive(userId: number, organizationId: string): Promise<void> {
    const tenant = await this.tenantModel.query().findOne({ organizationId });
    if (tenant && (await this.isInactive(userId, tenant))) {
      throw new ServiceError(
        MEMBER_INACTIVE,
        'Your access to this company was deactivated. Contact its administrator.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }
  }
}
