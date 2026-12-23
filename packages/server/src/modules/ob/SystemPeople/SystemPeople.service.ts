import { Inject, Injectable } from '@nestjs/common';
import * as Bluebird from 'bluebird';
import {
  companyState,
  SystemCompanyState,
} from '@/modules/ob/SystemAdmin/SystemCompanies.service';
import { withoutPendingInvites } from '@/modules/ob/PendingInvites/pendingInvites';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import {
  CompanyMember,
  CompanyMembersService,
  CompanyRole,
} from './CompanyMembers.service';
import { parseId, refusePeople } from './SystemPeople.errors';

/** How many company databases are read at the same time. */
const COMPANIES_AT_ONCE = 5;

export interface SystemPersonCompany {
  id: number;
  name: string | null;
  state: SystemCompanyState | 'suspended';
  isOwner: boolean;
  role: { id: number; name: string } | null;
  /** `unknown`: the company has no user for them, or can't be read. */
  memberState: 'active' | 'inactive' | 'unknown';
}

export interface SystemPerson {
  id: number;
  firstName: string | null;
  lastName: string | null;
  email: string;
  emailConfirmed: boolean;
  active: boolean;
  defaultCompanyId: number | null;
  companies: SystemPersonCompany[];
}

/** A company whose own database is there to be read. */
export const isReadable = (tenant: TenantModel): boolean =>
  tenant.isReady && !tenant.isDeleting;

/**
 * The logins of this installation with the companies they belong to. Names
 * every returned field: nothing about passwords, tokens or second factors.
 */
@Injectable()
export class SystemPeopleService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    private readonly suspensions: TenantSuspensionService,
    private readonly members: CompanyMembersService,
  ) {}

  /** Everybody who has a login; an open invitation is not one yet. */
  list(): Promise<SystemPerson[]> {
    return this.read();
  }

  async get(userId: number): Promise<SystemPerson> {
    const [person] = await this.read(userId);
    if (!person) throw refusePeople('PERSON_NOT_FOUND');
    return person;
  }

  async roles(companyId: string): Promise<CompanyRole[]> {
    const id = parseId(companyId);
    const tenant = id && (await this.tenantModel.query().findById(id));
    if (!tenant) throw refusePeople('COMPANY_NOT_FOUND');
    if (tenant.isDeleting) throw refusePeople('COMPANY_BEING_DELETED');
    if (!tenant.isReady) throw refusePeople('COMPANY_NOT_READY');
    try {
      return await this.members.readRoles(tenant);
    } catch {
      throw refusePeople('COMPANY_NOT_READABLE');
    }
  }

  private async read(userId?: number): Promise<SystemPerson[]> {
    const users = this.systemUserModel
      .query()
      .select(
        'users.id',
        'users.firstName',
        'users.lastName',
        'users.email',
        'users.active',
        'users.emailProvenAt',
        'users.defaultTenantId',
      )
      .modify(withoutPendingInvites)
      .orderBy('users.id');
    const memberships = this.userTenantModel
      .query()
      .withGraphFetched('tenant.metadata')
      .orderBy('id');
    if (userId !== undefined) {
      users.where('users.id', userId);
      memberships.where({ userId });
    }
    const [people, links] = await Promise.all([users, memberships]);

    const tenants = new Map<number, TenantModel>();
    const linksOf = new Map<number, UserTenant[]>();
    for (const link of links) {
      if (!link.tenant) continue;
      const id = Number(link.userId);
      tenants.set(Number(link.tenantId), link.tenant);
      linksOf.set(id, [...(linksOf.get(id) ?? []), link]);
    }
    const [suspended, membersOf] = await Promise.all([
      this.suspensions.findSuspendedIds([...tenants.keys()]),
      this.readMembers([...tenants.values()]),
    ]);

    return people.map((user) => {
      const id = Number(user.id);
      const companies = (linksOf.get(id) ?? []).map((link) => {
        const tenantId = Number(link.tenantId);
        const state = companyState(link.tenant);
        const member = membersOf.get(tenantId)?.get(id);
        const memberState: SystemPersonCompany['memberState'] = !member
          ? 'unknown'
          : member.active
            ? 'active'
            : 'inactive';
        return {
          id: tenantId,
          name: link.tenant.metadata?.name ?? null,
          state:
            suspended.has(tenantId) && state !== 'deleting'
              ? ('suspended' as const)
              : state,
          isOwner: link.role === 'owner',
          role: member?.role
            ? { id: member.role.id, name: member.role.name }
            : null,
          memberState,
        };
      });
      const defaultId = Number(user.defaultTenantId) || null;

      return {
        id,
        firstName: user.firstName ?? null,
        lastName: user.lastName ?? null,
        email: user.email,
        emailConfirmed: !!user.emailProvenAt,
        active: !!user.active,
        // One they no longer belong to is ignored at sign-in, so not shown.
        defaultCompanyId: companies.some((c) => c.id === defaultId)
          ? defaultId
          : null,
        companies,
      };
    });
  }

  /** By company, then by login. A company that can't be read is left out. */
  private async readMembers(
    tenants: TenantModel[],
  ): Promise<Map<number, Map<number, CompanyMember>>> {
    const found = new Map<number, Map<number, CompanyMember>>();
    await Bluebird.map(
      tenants.filter(isReadable),
      async (tenant) => {
        const members = await this.members.tryReadMembers(tenant);
        if (!members) return;
        found.set(
          Number(tenant.id),
          new Map(members.map((member) => [member.userId, member])),
        );
      },
      { concurrency: COMPANIES_AT_ONCE },
    );
    return found;
  }
}
