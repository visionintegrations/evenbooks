import { Inject, Injectable, Logger } from '@nestjs/common';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { retryOnDeadlock } from '@/modules/ob/PendingInvites/retryOnDeadlock';
import { SystemAdminWriteRefused } from '@/modules/ob/SystemAdmin/SystemAdminWrite.service';
import { Role } from '@/modules/Roles/models/Role.model';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { VendorCredit } from '@/modules/VendorCredit/models/VendorCredit';
import { Company, CompanyMembersService } from './CompanyMembers.service';
import { parseId, refusePeople } from './SystemPeople.errors';

type Login = Pick<SystemUser, 'id' | 'email'>;

/**
 * The users table of a company, changed from outside that company. Every change
 * is one statement that is saved at once: no transaction covers it together
 * with the system database, so the caller undoes it when the rest fails.
 */
@Injectable()
export class CompanyUserWritesService {
  private readonly logger = new Logger(CompanyUserWritesService.name);

  constructor(
    private readonly members: CompanyMembersService,
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    @Inject(Role.name)
    private readonly roleModel: TenantModelProxy<typeof Role>,
    @Inject(CreditNote.name)
    private readonly creditNoteModel: TenantModelProxy<typeof CreditNote>,
    @Inject(VendorCredit.name)
    private readonly vendorCreditModel: TenantModelProxy<typeof VendorCredit>,
  ) {}

  /** Somebody who joined the company, also when it deactivated them. */
  findMember(company: Company, login: Login): Promise<TenantUser | undefined> {
    return this.inCompany(company, async () => {
      const joined = () =>
        this.tenantUserModel()
          .query()
          .whereNotNull('inviteAcceptedAt')
          .withGraphFetched('role')
          .orderBy('id');
      return (
        (await joined().findOne({ systemUserId: login.id })) ??
        // Without a link, the email is all there is to go by.
        (await joined()
          .whereNull('systemUserId')
          .findOne({ email: login.email }))
      );
    });
  }

  /** The user the company made for an invitation nobody accepted. */
  findInvited(
    company: Company,
    emails: string[],
  ): Promise<TenantUser | undefined> {
    return this.inCompany(company, async () =>
      this.tenantUserModel()
        .query()
        .whereNull('inviteAcceptedAt')
        .whereIn('email', emails)
        .orderBy('id')
        .first(),
    );
  }

  async getRole(company: Company, roleId: unknown): Promise<Role> {
    const id = parseId(roleId);
    const role =
      id &&
      (await this.inCompany(company, async () =>
        this.roleModel().query().findById(id),
      ));
    if (!role) throw refusePeople('ROLE_NOT_FOUND');
    return role;
  }

  /** The company's database keeps a user that one of these refers to. */
  hasCredits(company: Company, userId: number): Promise<boolean> {
    return this.inCompany(
      company,
      async () =>
        (await this.creditNoteModel().query().where({ userId }).resultSize()) >
          0 ||
        (await this.vendorCreditModel()
          .query()
          .where({ userId })
          .resultSize()) > 0,
    );
  }

  async insert(company: Company, values: Partial<TenantUser>): Promise<number> {
    const user = await this.inCompany(company, () =>
      retryOnDeadlock(async () =>
        this.tenantUserModel().query().insert(values),
      ),
    );
    return Number(user.id);
  }

  /** Changes the user while they are as `expected`; tells whether they were. */
  async patch(
    company: Company,
    expected: Partial<TenantUser>,
    values: Partial<TenantUser>,
  ): Promise<boolean> {
    const patched = await this.inCompany(company, () =>
      retryOnDeadlock(async () =>
        this.tenantUserModel().query().where(expected).patch(values),
      ),
    );
    return patched > 0;
  }

  async delete(company: Company, which: Partial<TenantUser>): Promise<void> {
    await this.inCompany(company, () =>
      retryOnDeadlock(async () =>
        this.tenantUserModel().query().where(which).delete(),
      ),
    );
  }

  private async inCompany<T>(
    company: Company,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await this.members.runIn(company, work);
    } catch (error) {
      if (error instanceof SystemAdminWriteRefused) throw error;
      this.logger.error(
        `Could not use the database of company ${company.id}: ${(error as Error)?.message}`,
      );
      throw refusePeople('COMPANY_NOT_READABLE', `company ${company.id}`);
    }
  }
}
