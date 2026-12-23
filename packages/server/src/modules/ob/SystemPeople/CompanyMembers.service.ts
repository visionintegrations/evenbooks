import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { I18nService } from 'nestjs-i18n';
import { Role } from '@/modules/Roles/models/Role.model';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { Knex } from 'knex';

export type Company = Pick<TenantModel, 'id' | 'organizationId'>;

export interface CompanyRole {
  id: number;
  name: string;
  isAdmin: boolean;
}

/** A person as the company's own users table has them. */
export interface CompanyMember {
  userId: number;
  active: boolean;
  inviteAccepted: boolean;
  role: CompanyRole | null;
}

/** The active Admins of a company, by their login. */
export const activeAdminIds = (members: CompanyMember[]): number[] => [
  ...new Set(
    members
      .filter((m) => m.active && m.inviteAccepted && m.role?.isAdmin)
      .map((m) => m.userId),
  ),
];

/**
 * What a company's own database says about its members and roles, read from
 * outside that company. Every read throws when the database can't be read.
 */
@Injectable()
export class CompanyMembersService {
  private readonly logger = new Logger(CompanyMembersService.name);

  constructor(
    private readonly cls: ClsService,
    private readonly i18n: I18nService,
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    @Inject(Role.name)
    private readonly roleModel: TenantModelProxy<typeof Role>,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
  ) {}

  /** Runs `work` in the context of the company, and leaves the caller's alone. */
  runIn<T>(company: Company, work: () => Promise<T>): Promise<T> {
    return this.cls.run(async () => {
      this.cls.set('organizationId', company.organizationId);
      return work();
    });
  }

  readMembers(company: Company): Promise<CompanyMember[]> {
    return this.runIn(company, async () => {
      const [users, roles] = await Promise.all([
        this.tenantUserModel()
          .query()
          .select('systemUserId', 'active', 'inviteAcceptedAt', 'roleId')
          .whereNotNull('systemUserId'),
        this.findRoles(),
      ]);
      const roleOf = new Map(roles.map((role) => [role.id, role]));

      return users.map((user) => ({
        userId: Number(user.systemUserId),
        active: !!user.active,
        inviteAccepted: !!user.inviteAcceptedAt,
        role: roleOf.get(Number(user.roleId)) ?? null,
      }));
    });
  }

  /** The same, or null (and a line in the log) when it can't be read. */
  async tryReadMembers(company: Company): Promise<CompanyMember[] | null> {
    try {
      return await this.readMembers(company);
    } catch (error) {
      this.logger.error(
        `Could not read the members of company ${company.id}: ${(error as Error)?.message}`,
      );
      return null;
    }
  }

  readRoles(company: Company): Promise<CompanyRole[]> {
    return this.runIn(company, () => this.findRoles());
  }

  /**
   * Whether the person is an active Admin of the company and nobody else is one
   * who can sign in. The caller holds the lock on the company's row.
   */
  async isLastAdmin(
    userId: number,
    company: Company,
    trx: Knex.Transaction,
  ): Promise<boolean> {
    const admins = activeAdminIds(await this.readMembers(company));
    if (!admins.includes(userId)) return false;

    const others = admins.filter((id) => id !== userId);
    if (!others.length) return true;

    const other = await this.systemUserModel
      .query(trx)
      .select('users.id')
      .whereIn('users.id', others)
      .where('users.active', true)
      .whereExists(
        this.userTenantModel
          .query(trx)
          .whereColumn('user_tenants.userId', 'users.id')
          .where('user_tenants.tenantId', company.id),
      )
      .first();
    return !other;
  }

  private async findRoles(): Promise<CompanyRole[]> {
    const roles = await this.roleModel()
      .query()
      .select('id', 'name', 'slug', 'predefined')
      .orderBy('id');

    return roles.map((role) => ({
      id: Number(role.id),
      name: role.predefined ? String(this.i18n.t(role.name)) : role.name,
      isAdmin: role.slug === 'admin',
    }));
  }
}
