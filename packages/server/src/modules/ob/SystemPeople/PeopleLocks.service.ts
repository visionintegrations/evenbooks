import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { withoutPendingInvites } from '@/modules/ob/PendingInvites/pendingInvites';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { parseId, refusePeople } from './SystemPeople.errors';

/**
 * The locks of a change to a person. Always companies first and logins after
 * them, each in the order of their id, as deleting a company does. The caller's
 * transaction is READ COMMITTED, so what it reads after a lock is current.
 */
@Injectable()
export class PeopleLocksService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
  ) {}

  /** The locked companies that exist, by id. */
  async lockCompanies(
    ids: number[],
    trx: Knex.Transaction,
  ): Promise<TenantModel[]> {
    if (!ids.length) return [];
    return this.tenantModel
      .query(trx)
      .whereIn('id', ids)
      .orderBy('id')
      .forUpdate();
  }

  async lockCompany(
    companyId: unknown,
    trx: Knex.Transaction,
  ): Promise<TenantModel> {
    const id = parseId(companyId);
    const [company] = id ? await this.lockCompanies([id], trx) : [];
    if (!company) throw refusePeople('COMPANY_NOT_FOUND');
    return company;
  }

  /** Locks the login. An invitation nobody accepted is not a person yet. */
  async lockPerson(
    personId: unknown,
    trx: Knex.Transaction,
  ): Promise<SystemUser> {
    const id = parseId(personId);
    const locked =
      id &&
      (await this.systemUserModel
        .query(trx)
        .select('id')
        .findById(id)
        .forUpdate());
    const person =
      locked &&
      (await this.systemUserModel
        .query(trx)
        .modify(withoutPendingInvites)
        .findById(id));
    if (!person) throw refusePeople('PERSON_NOT_FOUND');
    return person;
  }

  /** Locks all companies of the person, and then the login. */
  async lockPersonWithCompanies(
    personId: unknown,
    trx: Knex.Transaction,
  ): Promise<{ person: SystemUser; companies: TenantModel[] }> {
    const id = parseId(personId);
    if (!id) throw refusePeople('PERSON_NOT_FOUND');

    const locked = await this.lockCompanies(
      await this.companyIds(id, trx),
      trx,
    );
    const person = await this.lockPerson(id, trx);

    // Joining a company locks the login first, so from here on none is added.
    const now = new Set(await this.companyIds(id, trx));
    const companies = locked.filter((company) => now.has(Number(company.id)));
    if (companies.length !== now.size) throw refusePeople('PERSON_CHANGED');
    return { person, companies };
  }

  async companyIds(userId: number, trx: Knex.Transaction): Promise<number[]> {
    const rows = await this.userTenantModel
      .query(trx)
      .select('tenantId')
      .where({ userId });
    return [...new Set(rows.map((row) => Number(row.tenantId)))];
  }
}
