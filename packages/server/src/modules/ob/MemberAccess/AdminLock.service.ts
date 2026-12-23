import { Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { ServiceError } from '@/modules/Items/ServiceError';
import { OB_MEMBERS_ERRORS, refuse } from '@/modules/ob/Members/Members.rules';
import { CompanyMembersService } from '@/modules/ob/SystemPeople/CompanyMembers.service';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';

/**
 * Evenbooks: a company that takes the Admin role or the access from a member
 * must keep an Admin who can sign in. MemberManagementGuard checks that before
 * the request, but another change may come in between: this checks it again
 * under the lock on the company's row, which the system admin takes too.
 */
@Injectable()
export class AdminLockService {
  constructor(
    private readonly cls: ClsService,
    private readonly members: CompanyMembersService,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  /**
   * Runs `write`, which saves the change to the company's own users table and
   * nothing else: it must lock no login, as those come after the company.
   */
  async whileAnotherAdminStays<T>(
    systemUserId: number | null | undefined,
    write: () => Promise<T>,
  ): Promise<T> {
    // An invitation nobody accepted is no Admin yet.
    if (!systemUserId) return write();

    const organizationId = this.cls.get<string>('organizationId');
    return this.systemUserModel.transaction(async (trx) => {
      const company = await this.tenantModel
        .query(trx)
        .findOne({ organizationId })
        .forUpdate()
        .throwIfNotFound();
      if (await this.members.isLastAdmin(Number(systemUserId), company, trx)) {
        const { code, message, status } = refuse(OB_MEMBERS_ERRORS.LAST_ADMIN);
        throw new ServiceError(code, message, null, status);
      }
      return write();
    });
  }
}
