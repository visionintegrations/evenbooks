import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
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
  private readonly logger = new Logger(MemberAccessService.name);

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

    return this.hasUser(userId, company, false);
  }

  /** Stricter than "not deactivated": the company has an active user for them. */
  async isActiveMember(userId: number, company: Company): Promise<boolean> {
    return company.isReady && this.hasUser(userId, company, true);
  }

  private hasUser(
    userId: number,
    company: Company,
    active: boolean,
  ): Promise<boolean> {
    // In a context of its own: the caller may be in another company, or none.
    return this.cls.run(async () => {
      this.cls.set('organizationId', company.organizationId);
      // A dashboard connects outside a request, where nothing did this yet.
      await this.cls.resolveProxyProviders();
      const user = await this.tenantUserModel()
        .query()
        .select('id')
        .findOne({ systemUserId: userId, active });
      return !!user;
    });
  }

  async isInactiveIn(userId: number, organizationId: string): Promise<boolean> {
    const tenant = await this.tenantModel.query().findOne({ organizationId });
    return !!tenant && (await this.isInactive(userId, tenant));
  }

  /**
   * For a list of companies: one that can't be read is in neither set, so that
   * it doesn't hide the others and nothing of it is shown.
   */
  async readAccess(
    userId: number,
    companies: Company[],
  ): Promise<{ active: Set<number>; inactive: Set<number> }> {
    const access = { active: new Set<number>(), inactive: new Set<number>() };
    await Promise.all(
      companies.map(async (company) => {
        try {
          const inactive = await this.isInactive(userId, company);
          access[inactive ? 'inactive' : 'active'].add(Number(company.id));
        } catch (error) {
          this.logger.error(
            `Could not read the access to company ${company.id}: ${(error as Error)?.message}`,
          );
        }
      }),
    );
    return access;
  }

  async assertActive(userId: number, organizationId: string): Promise<void> {
    if (await this.isInactiveIn(userId, organizationId)) {
      throw new ServiceError(
        MEMBER_INACTIVE,
        'Your access to this company was deactivated. Contact its administrator.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }
  }
}
