import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { UsableCompanyService } from '@/modules/ob/MemberAccess/UsableCompany.service';
import { revokeUserApiKeys } from '@/modules/ob/Security/apiKeyAccess';
import { revokeUserTokens } from '@/modules/ob/Security/tokenRevocation';
import { SystemAdminActor } from '@/modules/ob/SystemAdmin/SystemAdminAudit.service';
import { SystemAdminWriteService } from '@/modules/ob/SystemAdmin/SystemAdminWrite.service';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { AccessEndedService } from './AccessEnded.service';
import { CompanyMembersService } from './CompanyMembers.service';
import { PeopleLocksService } from './PeopleLocks.service';
import { refusePeople } from './SystemPeople.errors';
import {
  isReadable,
  SystemPeopleService,
  SystemPerson,
} from './SystemPeople.service';

export interface SystemPersonAnswer {
  person: SystemPerson;
}

/** As it was sent: checked here, not by a DTO, so a refusal is recorded. */
type Body = Record<string, unknown>;
export const fieldsOf = (body: unknown): Body => (body ?? {}) as Body;

/** Only for a change that writes to the system database alone. */
const SYSTEM_ONLY = {
  reasonOptional: true,
  readCommitted: true,
  retryDeadlocks: true,
} as const;

/** The system admin's changes to a login. All are safe to repeat. */
@Injectable()
export class SystemPeopleWritesService {
  constructor(
    private readonly writes: SystemAdminWriteService,
    private readonly people: SystemPeopleService,
    private readonly locks: PeopleLocksService,
    private readonly members: CompanyMembersService,
    private readonly usable: UsableCompanyService,
    private readonly accessEnded: AccessEndedService,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,
  ) {}

  /** Closes the login everywhere and ends its sessions and API keys. A company
   * can't undo it. */
  async deactivate(
    actor: SystemAdminActor,
    personId: string,
    body: unknown,
  ): Promise<SystemPersonAnswer> {
    const { reason, confirm } = fieldsOf(body);
    const { id, companies } = await this.writes.run(
      actor,
      { action: 'people.deactivate', target: personId, reason },
      async (trx) => {
        const { person, companies } = await this.locks.lockPersonWithCompanies(
          personId,
          trx,
        );
        if (Number(person.id) === Number(actor.userId)) {
          throw refusePeople('CANNOT_DEACTIVATE_SELF');
        }
        if (typeof confirm !== 'string' || confirm.trim() !== person.email) {
          throw refusePeople('CONFIRMATION_MISMATCH');
        }
        if (person.active) {
          await this.assertOthersCanManage(Number(person.id), companies, trx);
        }
        await this.systemUserModel
          .query(trx)
          .where('id', person.id)
          .patch({ active: false, deactivatedByOperatorAt: new Date() });
        await revokeUserTokens(this.systemUserModel, person.id, trx);
        await revokeUserApiKeys(this.apiKeyModel, person.id, trx);
        return { id: Number(person.id), companies };
      },
      SYSTEM_ONLY,
    );
    this.accessEnded.afterCommit(id, companies);
    return { person: await this.people.get(id) };
  }

  /** Lets the login in again. What was ended stays ended. */
  async activate(
    actor: SystemAdminActor,
    personId: string,
    body: unknown,
  ): Promise<SystemPersonAnswer> {
    const { reason } = fieldsOf(body);
    const id = await this.writes.run(
      actor,
      { action: 'people.activate', target: personId, reason },
      async (trx) => {
        const person = await this.locks.lockPerson(personId, trx);
        await this.systemUserModel
          .query(trx)
          .where('id', person.id)
          .patch({ active: true, deactivatedByOperatorAt: null });
        return Number(person.id);
      },
      SYSTEM_ONLY,
    );
    return { person: await this.people.get(id) };
  }

  /** Where the person starts after signing in; null leaves it to the server. */
  async setDefaultCompany(
    actor: SystemAdminActor,
    personId: string,
    body: unknown,
  ): Promise<SystemPersonAnswer> {
    const { reason, companyId } = fieldsOf(body);
    const id = await this.writes.run(
      actor,
      {
        action:
          companyId === null
            ? 'people.clear_default_company'
            : 'people.set_default_company',
        target: companyId ? `${personId}:${companyId}` : personId,
        reason,
      },
      async (trx) => {
        const company =
          companyId === null
            ? null
            : await this.locks.lockCompany(companyId, trx);
        const person = await this.locks.lockPerson(personId, trx);
        if (company) {
          if (!person.active) throw refusePeople('PERSON_INACTIVE');
          if (!(await this.usable.isUsable(person.id, company, trx))) {
            throw refusePeople('COMPANY_NOT_USABLE');
          }
        }
        await this.systemUserModel
          .query(trx)
          .where('id', person.id)
          .patch({ defaultTenantId: company ? company.id : null });
        return Number(person.id);
      },
      SYSTEM_ONLY,
    );
    return { person: await this.people.get(id) };
  }

  /**
   * Every company the person is in must keep an Admin who can sign in. One that
   * was never set up has no users yet, and one that is being deleted needs none.
   */
  private async assertOthersCanManage(
    userId: number,
    companies: TenantModel[],
    trx: Knex.Transaction,
  ): Promise<void> {
    for (const company of companies.filter(isReadable)) {
      let isLast: boolean;
      try {
        isLast = await this.members.isLastAdmin(userId, company, trx);
      } catch {
        // Not known, so not allowed.
        throw refusePeople('COMPANY_NOT_READABLE', `company ${company.id}`);
      }
      if (isLast) {
        throw refusePeople('LAST_ADMIN_REQUIRED', `company ${company.id}`);
      }
    }
  }
}
