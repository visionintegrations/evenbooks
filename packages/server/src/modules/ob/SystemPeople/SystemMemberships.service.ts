import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { InviteAccountsService } from '@/modules/ob/PendingInvites/InviteAccounts.service';
import { invitesOf } from '@/modules/ob/PendingInvites/pendingInvites';
import { isDeadlock } from '@/modules/ob/PendingInvites/retryOnDeadlock';
import { AuthEventsService } from '@/modules/ob/Security/AuthEvents.service';
import type { ObAuthEventType } from '@/modules/ob/Security/Security.constants';
import { SystemAdminActor } from '@/modules/ob/SystemAdmin/SystemAdminAudit.service';
import {
  SystemAdminWrite,
  SystemAdminWriteService,
} from '@/modules/ob/SystemAdmin/SystemAdminWrite.service';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { Role } from '@/modules/Roles/models/Role.model';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';
import { AccessEndedService } from './AccessEnded.service';
import { CompanyMembersService } from './CompanyMembers.service';
import { CompanyUserWritesService } from './CompanyUserWrites.service';
import { PeopleLocksService } from './PeopleLocks.service';
import { refusePeople } from './SystemPeople.errors';
import { SystemPeopleService } from './SystemPeople.service';
import { fieldsOf, SystemPersonAnswer } from './SystemPeopleWrites.service';

/** Never repeated on a deadlock: the company's database is changed too. */
const TWO_DATABASES = { reasonOptional: true, readCommitted: true } as const;

/** What a change works with: the rows are locked, company first. */
interface Locked {
  trx: Knex.Transaction;
  company: TenantModel;
  person: SystemUser;
  membership?: UserTenant;
}

type Undo = (trx: Knex.Transaction) => Promise<unknown>;

/** A change that is being saved, and how to undo it in the company. */
interface Change extends Locked {
  /** Set before the company's database is changed: its answer can get lost. */
  undoWith(undo: Undo): void;
}

/**
 * The system admin puts a login in a company, changes its role there and takes
 * it out. The company's own users table is in another database, so it is
 * changed last, under the locks of the system database, and put back when the
 * rest can't be saved. Doing the same again always ends well.
 */
@Injectable()
export class SystemMembershipsService {
  private readonly logger = new Logger(SystemMembershipsService.name);

  constructor(
    private readonly writes: SystemAdminWriteService,
    private readonly people: SystemPeopleService,
    private readonly locks: PeopleLocksService,
    private readonly members: CompanyMembersService,
    private readonly companyUsers: CompanyUserWritesService,
    private readonly inviteAccounts: InviteAccountsService,
    private readonly suspensions: TenantSuspensionService,
    private readonly authEvents: AuthEventsService,
    private readonly accessEnded: AccessEndedService,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(UserInvite.name)
    private readonly inviteModel: typeof UserInvite,
    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,
  ) {}

  /**
   * Makes the login a member, or an active one again. An invitation of the
   * company to the same person is used up.
   */
  async add(
    actor: SystemAdminActor,
    personId: string,
    body: unknown,
  ): Promise<SystemPersonAnswer> {
    const { reason, companyId, roleId, acceptUnconfirmedEmail } =
      fieldsOf(body);
    return this.change(
      actor,
      { action: 'people.add_company', reason },
      [personId, companyId, roleId],
      async (change) => {
        const { trx, company, person, membership } = change;
        const suspended = await this.suspensions.findSuspendedIds(
          [Number(company.id)],
          trx,
        );
        if (suspended.size) throw refusePeople('COMPANY_SUSPENDED');

        const role = await this.companyUsers.getRole(company, roleId);
        const member = await this.companyUsers.findMember(company, person);
        if (membership && member?.active) throw refusePeople('ALREADY_MEMBER');

        await this.assertLoginOpens(change, member);
        if (membership) this.assertRole(actor, change, role, member);
        else if (!person.emailProvenAt && acceptUnconfirmedEmail !== true) {
          throw refusePeople('EMAIL_NOT_CONFIRMED');
        }
        const user = member ?? (await this.takeOverInvite(change));
        await this.join(change);
        const userId = await this.saveUser(change, user, role);

        await this.record(actor, change, {
          event: membership ? 'user_activated' : 'user_added',
          detail: { tenant_user_id: userId, role: role.slug ?? null },
        });
        if (membership && member && Number(member.roleId) !== Number(role.id)) {
          await this.recordRole(actor, change, member, role);
        }
      },
    );
  }

  async changeRole(
    actor: SystemAdminActor,
    personId: string,
    companyId: string,
    body: unknown,
  ): Promise<SystemPersonAnswer> {
    const { reason, roleId } = fieldsOf(body);
    return this.change(
      actor,
      { action: 'people.change_role', reason },
      [personId, companyId, roleId],
      async (change) => {
        const { company, person, membership } = change;
        const member =
          membership && (await this.companyUsers.findMember(company, person));
        if (!member) throw refusePeople('NOT_A_MEMBER');
        if (person.deactivatedByOperatorAt) {
          throw refusePeople('PERSON_INACTIVE');
        }
        const role = await this.companyUsers.getRole(company, roleId);
        this.assertRole(actor, change, role, member);
        if (Number(member.roleId) === Number(role.id)) return;

        if (role.slug !== 'admin') await this.assertNotLastAdmin(change);

        const before = { id: member.id, roleId: member.roleId };
        const after = { id: member.id, roleId: role.id };
        change.undoWith(async (undoTrx) => {
          // Another Admin may have gone since, because this one was there.
          const stays =
            member.role?.slug !== 'admin' &&
            (await this.members.isLastAdmin(
              Number(person.id),
              company,
              undoTrx,
            ));
          if (!stays) await this.companyUsers.patch(company, after, before);
        });
        if (!(await this.companyUsers.patch(company, before, after))) {
          throw refusePeople('PERSON_CHANGED');
        }
        await this.recordRole(actor, change, member, role);
      },
    );
  }

  /**
   * Ends the access to the company. The login stays, also in no company. In
   * three steps: the company's user is deactivated, the rest is saved, and that
   * user is deleted. A removal that got no further than that can be repeated.
   */
  async remove(
    actor: SystemAdminActor,
    personId: string,
    companyId: string,
    body: unknown,
  ): Promise<SystemPersonAnswer> {
    const { reason, confirm } = fieldsOf(body);
    return this.change(
      actor,
      { action: 'people.remove_company', reason },
      [personId, companyId],
      async (change) => {
        const { company, person, membership } = change;
        const member = await this.companyUsers.findMember(company, person);
        if (!membership && !member) throw refusePeople('NOT_A_MEMBER');
        if (Number(person.id) === Number(actor.userId)) {
          throw refusePeople('CANNOT_DELETE_SELF');
        }
        if (typeof confirm !== 'string' || confirm.trim() !== person.email) {
          throw refusePeople('CONFIRMATION_MISMATCH');
        }
        if (membership?.role === 'owner') {
          throw refusePeople('OWNER_CANNOT_BE_REMOVED');
        }
        await this.assertNotLastAdmin(change);
        if (
          member &&
          (await this.companyUsers.hasCredits(company, Number(member.id)))
        ) {
          throw refusePeople('USER_HAS_ASSOCIATED_TRANSACTIONS');
        }
        await this.leave(change);
        if (member?.active) {
          const { id } = member;
          change.undoWith(async (undoTrx) => {
            if (!(await this.membershipOf(person, company, undoTrx))) return;
            await this.companyUsers.patch(
              company,
              { id, active: false },
              { active: true },
            );
          });
          await this.companyUsers.patch(company, { id }, { active: false });
        }
        if (membership) {
          await this.record(actor, change, {
            event: 'user_deleted',
            detail: {
              tenant_user_id: member ? Number(member.id) : null,
              role: member?.role?.slug ?? null,
            },
          });
        }
        return member;
      },
      (locked, member) => this.deleteUser(locked, member),
    );
  }

  /**
   * Runs one change under the locks, with its audit row, and undoes what it did
   * to the company when it fails. `finish` comes after the change is saved.
   */
  private async change<T>(
    actor: SystemAdminActor,
    entry: Omit<SystemAdminWrite, 'target'>,
    target: unknown[],
    work: (change: Change) => Promise<T>,
    finish?: (saved: Pick<Locked, 'company' | 'person'>, result: T) => unknown,
  ): Promise<SystemPersonAnswer> {
    const [personId, companyId] = target;
    let locked: Locked | undefined;
    let undo: Undo | undefined;
    let result: T;
    try {
      result = await this.writes.run(
        actor,
        { ...entry, target: target.map(asTarget).join(':') },
        async (trx) => {
          try {
            locked = await this.lock(personId, companyId, trx);
            return await work({
              ...locked,
              undoWith: (how) => {
                undo = how;
              },
            });
          } catch (error) {
            // The other one goes first; nothing of this was saved.
            throw isDeadlock(error) ? refusePeople('PERSON_CHANGED') : error;
          }
        },
        TWO_DATABASES,
      );
    } catch (error) {
      if (locked && undo) await this.undo(locked, undo);
      throw error;
    }
    const { person, company } = locked!;
    this.accessEnded.afterCommit(Number(person.id), [company]);
    await finish?.({ person, company }, result);
    return { person: await this.people.get(Number(person.id)) };
  }

  private async lock(
    personId: unknown,
    companyId: unknown,
    trx: Knex.Transaction,
  ): Promise<Locked> {
    const company = await this.locks.lockCompany(companyId, trx);
    const person = await this.locks.lockPerson(personId, trx);
    if (company.isDeleting) throw refusePeople('COMPANY_BEING_DELETED');
    if (!company.isReady) throw refusePeople('COMPANY_NOT_READY');

    const membership = await this.membershipOf(person, company, trx);
    return { trx, company, person, membership };
  }

  /** Under the same locks, as another change may have come in between. */
  private async undo({ company, person }: Locked, undo: Undo): Promise<void> {
    try {
      await this.inviteAccounts.transaction(async (trx) => {
        await this.locks.lockCompany(company.id, trx);
        await this.locks.lockPerson(person.id, trx);
        await undo(trx);
      });
    } catch (error) {
      this.logger.error(
        `Could not undo a change to user ${person.id} in company ${company.id}: ${(error as Error)?.message}`,
      );
    }
    this.accessEnded.afterCommit(Number(person.id), [company]);
  }

  private async membershipOf(
    person: SystemUser,
    company: TenantModel,
    trx: Knex.Transaction,
  ): Promise<UserTenant | undefined> {
    return this.userTenantModel
      .query(trx)
      .findOne({ userId: person.id, tenantId: company.id });
  }

  /**
   * A closed login is opened first, with one exception: a company that
   * deactivates somebody who is in no other one closes the login with it, so
   * making them active there again opens it.
   */
  private async assertLoginOpens(
    { trx, person, membership }: Locked,
    member: TenantUser | undefined,
  ): Promise<void> {
    if (person.active) return;
    const closedByCompany =
      !person.deactivatedByOperatorAt &&
      membership &&
      member &&
      (await this.locks.companyIds(Number(person.id), trx)).length === 1;
    if (!closedByCompany) throw refusePeople('PERSON_INACTIVE');
  }

  /** The rules for the role of somebody who is in the company. */
  private assertRole(
    actor: SystemAdminActor,
    { person, membership }: Locked,
    role: Role,
    member: TenantUser | undefined,
  ): void {
    const changes = Number(member?.roleId) !== Number(role.id);
    if (changes && Number(person.id) === Number(actor.userId)) {
      throw refusePeople('CANNOT_AUTHORIZED_USER_MUTATE_ROLE');
    }
    if (membership?.role === 'owner' && role.slug !== 'admin') {
      throw refusePeople('OWNER_MUST_STAY_ADMIN');
    }
  }

  private async assertNotLastAdmin({
    trx,
    company,
    person,
  }: Locked): Promise<void> {
    let isLast: boolean;
    try {
      isLast = await this.members.isLastAdmin(Number(person.id), company, trx);
    } catch {
      // Not known, so not allowed.
      throw refusePeople('COMPANY_NOT_READABLE', `company ${company.id}`);
    }
    if (isLast) throw refusePeople('LAST_ADMIN_REQUIRED');
  }

  /** The company's user of its invitation, which leads nowhere after this. */
  private async takeOverInvite({
    trx,
    company,
    person,
  }: Locked): Promise<TenantUser | undefined> {
    // It may have been sent to an email they had before.
    const invites = await this.inviteModel
      .query(trx)
      .modify(invitesOf, Number(company.id), asInvited(person));
    return this.companyUsers.findInvited(company, [
      person.email,
      ...invites.map(({ email }) => email),
    ]);
  }

  /** What the system database keeps of a member. */
  private async join(locked: Locked): Promise<void> {
    const { trx, company, person, membership } = locked;
    await this.deleteInvites(locked);
    if (!membership) {
      await this.userTenantModel.query(trx).insert({
        userId: person.id,
        tenantId: company.id,
        role: 'member',
      });
    }
    await this.patchLogin(locked, {
      active: true,
      ...(person.tenantId ? {} : { tenantId: company.id }),
    });
  }

  /** The API keys of the company go with the membership. */
  private async leave(locked: Locked): Promise<void> {
    const { trx, company, person } = locked;
    const membership = { userId: person.id, tenantId: company.id };
    const isHere = (id: unknown) => Number(id) === Number(company.id);

    await this.deleteInvites(locked);
    await this.apiKeyModel.query(trx).where(membership).delete();
    await this.userTenantModel.query(trx).where(membership).delete();
    await this.patchLogin(locked, {
      ...(isHere(person.defaultTenantId) ? { defaultTenantId: null } : {}),
      ...(isHere(person.tenantId) ? { tenantId: null } : {}),
    });
  }

  private async deleteInvites({ trx, company, person }: Locked): Promise<void> {
    await this.inviteAccounts.deleteInvites(
      Number(company.id),
      asInvited(person),
      trx,
    );
  }

  private async patchLogin(
    { trx, person }: Locked,
    values: Partial<SystemUser>,
  ): Promise<void> {
    await this.systemUserModel
      .query(trx)
      .where('id', person.id)
      .patch({
        ...values,
        // In no company and without this, a login looks like an invitation.
        ...(person.inviteAcceptedAt
          ? {}
          : { inviteAcceptedAt: new Date().toISOString().slice(0, 10) }),
      });
  }

  /** Saves the active user in the company, and returns their id there. */
  private async saveUser(
    change: Change,
    user: TenantUser | undefined,
    role: Role,
  ): Promise<number> {
    const { company, person, membership } = change;
    const systemUserId = Number(person.id);
    const values: Partial<TenantUser> = {
      active: true,
      roleId: role.id,
      systemUserId,
      inviteAcceptedAt: user?.inviteAcceptedAt ?? new Date(),
      // Somebody who was in the company keeps the name they have there.
      ...(membership && user
        ? {}
        : {
            firstName: person.firstName,
            lastName: person.lastName,
            email: person.email,
          }),
    };
    const undoWith = (undo: () => Promise<unknown>) =>
      change.undoWith(async (trx) => {
        const stays = membership
          ? // Another Admin may have gone since, because this one was there.
            await this.members.isLastAdmin(systemUserId, company, trx)
          : await this.membershipOf(person, company, trx);
        if (!stays) await undo();
      });

    if (!user) {
      undoWith(() => this.companyUsers.delete(company, { systemUserId }));
      return this.companyUsers.insert(company, values);
    }
    const { id, active, roleId, inviteAcceptedAt, firstName, lastName, email } =
      user;
    undoWith(() =>
      this.companyUsers.patch(
        company,
        { id, systemUserId, roleId: role.id, active: true },
        {
          active,
          roleId,
          inviteAcceptedAt,
          firstName,
          lastName,
          email,
          systemUserId: user.systemUserId,
        },
      ),
    );
    // The company may be taking the invitation back at this moment.
    if (!(await this.companyUsers.patch(company, { id, active }, values))) {
      throw refusePeople('PERSON_CHANGED');
    }
    return Number(id);
  }

  /** The last step of a removal, unless they are back by now. */
  private async deleteUser(
    { company, person }: Pick<Locked, 'company' | 'person'>,
    member: TenantUser | undefined,
  ): Promise<void> {
    if (!member) return;
    try {
      await this.inviteAccounts.transaction(async (trx) => {
        await this.locks.lockCompany(company.id, trx);
        await this.locks.lockPerson(person.id, trx);
        if (await this.membershipOf(person, company, trx)) return;
        await this.companyUsers.delete(company, { id: member.id });
      });
    } catch (error) {
      this.logger.error(
        `User ${person.id} has no access to company ${company.id} any more, but is still in its list: ${(error as Error)?.message}`,
      );
      throw refusePeople('REMOVAL_NOT_FINISHED');
    }
  }

  private recordRole(
    actor: SystemAdminActor,
    locked: Locked,
    member: TenantUser,
    role: Role,
  ): Promise<void> {
    return this.record(actor, locked, {
      event: 'user_role_changed',
      detail: {
        tenant_user_id: Number(member.id),
        from: member.role?.slug ?? null,
        to: role.slug ?? null,
      },
    });
  }

  /** In the audit trail of the company; saved with the change or not at all. */
  private record(
    actor: SystemAdminActor,
    { trx, company, person }: Locked,
    entry: {
      event: ObAuthEventType;
      detail: Record<string, string | number | null>;
    },
  ): Promise<void> {
    return this.authEvents.recordInTransaction(
      {
        ...entry,
        userId: Number(person.id),
        actorUserId: Number(actor.userId),
        tenantId: Number(company.id),
      },
      trx,
    );
  }
}

const asInvited = (person: SystemUser) => ({
  email: person.email,
  systemUserId: Number(person.id),
});

/** An id as it was sent; anything else is not kept. */
const asTarget = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? `${value}` : '';
