import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';
import { IsolationLevel } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { retryOnDeadlock } from './retryOnDeadlock';
import {
  insertPendingAccount,
  moveOtherInvites,
  withoutDeactivated,
} from './pendingAccounts';
import {
  InvitedPerson,
  invitesOf,
  onlyPendingInvites,
  withoutPendingInvites,
} from './pendingInvites';

/**
 * Evenbooks: which account an invitation leads to, and what happens to it when
 * a company takes the invitation back or removes the person.
 *
 * An email has one account, whichever companies invite it: an invitation points
 * at the account that exists, or at one unaccepted row that every inviting
 * company shares.
 *
 * Inviting, accepting and removing the same person wait for each other on the
 * rows of their accounts. Every path locks those first, in the order of their
 * id, and touches invitations and memberships only after that.
 */
@Injectable()
export class InviteAccountsService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(UserInvite.name)
    private readonly inviteModel: typeof UserInvite,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,

    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,

    @Inject(SystemKnexConnection)
    private readonly systemKnex: Knex,
  ) {}

  /**
   * Each read sees what others have saved by then, so what is read after
   * waiting for a lock is current. It also locks no gaps between rows.
   *
   * Never repeats the work: an acceptance changes the company's database too.
   */
  transaction<T>(work: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
    return this.systemKnex.transaction(work, {
      isolationLevel: IsolationLevel.READ_COMMITTED,
    });
  }

  /** Replaces the company's invitation of this person with a new one. */
  async issue(
    tenantId: number,
    person: InvitedPerson,
    token: string,
  ): Promise<UserInvite> {
    return this.transaction(async (trx) => {
      const userId = await this.accountToInvite(tenantId, person.email, trx);
      await this.deleteInvites(tenantId, person, trx);

      return this.inviteModel
        .query(trx)
        .insert({ email: person.email, tenantId, userId, token });
    });
  }

  /** Locks every account with the email, and the given ones. */
  async lockAccounts(
    email: string,
    userIds: Array<number | null | undefined>,
    trx: Knex.Transaction,
  ): Promise<SystemUser[]> {
    // Found without a lock and locked by id, so the order is always the same.
    const found = await this.systemUserModel
      .query(trx)
      .select('id')
      .where({ email })
      .orWhereIn('id', userIds.filter(Boolean));
    if (!found.length) return [];

    return this.systemUserModel
      .query(trx)
      .whereIn(
        'id',
        found.map(({ id }) => id),
      )
      .orderBy('id')
      .forUpdate();
  }

  /** The account an invitation leads to, if there is one. */
  async findLogin(
    invite: Pick<UserInvite, 'userId' | 'email'>,
    trx?: Knex.Transaction,
  ): Promise<SystemUser | undefined> {
    const logins = () =>
      this.systemUserModel.query(trx).modify(withoutPendingInvites);

    // The account it was sent to, even if its email changed since.
    return (
      (await logins().findById(invite.userId)) ??
      (await logins().findOne({ email: invite.email }).orderBy('id'))
    );
  }

  /** Deletes the company's invitations of this person; returns how many. */
  async deleteInvites(
    tenantId: number,
    person: InvitedPerson,
    trx: Knex.Transaction,
  ): Promise<number> {
    const invites = await this.inviteModel
      .query(trx)
      .select('id')
      .modify(invitesOf, tenantId, person);
    if (!invites.length) return 0;

    // By id, so that no row of anybody else is locked on the way.
    return this.inviteModel
      .query(trx)
      .whereIn(
        'id',
        invites.map(({ id }) => id),
      )
      .delete();
  }

  /**
   * Takes back the company's invitation of this person, and ends their
   * membership unless the company still has a user for them. Runs in the context
   * of the company, after it changed its own users table.
   *
   * The account stays as long as it is in a company. One that is in none any
   * more, or that nobody ever used, goes, except one that the system admin
   * deactivated; what other companies sent it stays.
   * @param leavingId - the company's user that is deleted after this, so it
   * doesn't count as one the company still has.
   */
  async remove(
    tenantId: number,
    person: InvitedPerson,
    leavingId?: number,
  ): Promise<void> {
    const work = async (trx: Knex.Transaction) => {
      const invites = await this.inviteModel
        .query(trx)
        .modify(invitesOf, tenantId, person);
      // Somebody who is accepting right now is done after this, or refused.
      const accounts = await this.lockAccounts(
        person.email,
        [...invites.map(({ userId }) => userId), person.systemUserId],
        trx,
      );
      await this.deleteInvites(tenantId, person, trx);
      const left = await this.endMemberships(
        tenantId,
        accounts,
        trx,
        leavingId,
      );
      const unused = await this.findUnused(accounts, trx);
      const leaving = await withoutDeactivated(left, trx);

      await this.deleteAccounts([...leaving, ...unused], tenantId, trx);
    };
    // Safe to repeat: it changes nothing outside this transaction.
    await retryOnDeadlock(() => this.transaction(work));
  }

  /** Returns the ids of the accounts that are in no company after this. */
  private async endMemberships(
    tenantId: number,
    accounts: SystemUser[],
    trx: Knex.Transaction,
    leavingId?: number,
  ): Promise<number[]> {
    const memberships = await this.userTenantModel
      .query(trx)
      .where({ tenantId })
      .whereIn(
        'userId',
        accounts.map(({ id }) => id),
      );
    if (!memberships.length) return [];

    const joined = new Set(memberships.map(({ userId }) => Number(userId)));
    const staying = await this.findStaying(accounts, leavingId);
    const leaving = accounts
      .map(({ id }) => Number(id))
      .filter((id) => joined.has(id) && !staying.has(id));
    if (!leaving.length) return [];

    await this.apiKeyModel
      .query(trx)
      .where({ tenantId })
      .whereIn('userId', leaving)
      .delete();
    await this.userTenantModel
      .query(trx)
      .where({ tenantId })
      .whereIn('userId', leaving)
      .delete();
    const elsewhere = await this.userTenantModel
      .query(trx)
      .whereIn('userId', leaving);
    const kept = new Set(elsewhere.map(({ userId }) => Number(userId)));
    return leaving.filter((id) => !kept.has(id));
  }

  /** The accounts that the current company has an accepted user for. */
  private async findStaying(
    accounts: SystemUser[],
    leavingId?: number,
  ): Promise<Set<number>> {
    const members = await this.tenantUserModel()
      .query()
      .whereNotNull('inviteAcceptedAt')
      .modify((members) => {
        if (leavingId) members.whereNot('id', leavingId);
      })
      .where((either) => {
        either
          .whereIn(
            'systemUserId',
            accounts.map(({ id }) => id),
          )
          // Without a link, the email is all there is to go by.
          .orWhere((unlinked) => {
            unlinked.whereNull('systemUserId').whereIn(
              'email',
              accounts.map(({ email }) => email),
            );
          });
      });
    const isOf = (account: SystemUser) => (member: TenantUser) =>
      member.systemUserId
        ? Number(member.systemUserId) === Number(account.id)
        : member.email.toLowerCase() === account.email.toLowerCase();
    return new Set(
      accounts
        .filter((account) => members.some(isOf(account)))
        .map(({ id }) => Number(id)),
    );
  }

  /** The accounts nobody ever used, and no company invites any more. */
  private async findUnused(
    accounts: SystemUser[],
    trx: Knex.Transaction,
  ): Promise<number[]> {
    const ids = accounts.map(({ id }) => id);
    const invited = await this.inviteModel.query(trx).whereIn('userId', ids);
    const unused = await this.systemUserModel
      .query(trx)
      .select('id')
      .whereIn('id', ids)
      .whereNotIn(
        'id',
        invited.map(({ userId }) => userId),
      )
      .whereNull('password')
      .whereNull('googleId')
      .modify(onlyPendingInvites);
    return unused.map(({ id }) => Number(id));
  }

  private async deleteAccounts(
    userIds: number[],
    tenantId: number,
    trx: Knex.Transaction,
  ): Promise<void> {
    if (!userIds.length) return;
    await moveOtherInvites(userIds, tenantId, trx);
    await this.apiKeyModel.query(trx).whereIn('userId', userIds).delete();
    await this.systemUserModel.query(trx).whereIn('id', userIds).delete();
  }

  private async accountToInvite(
    tenantId: number,
    email: string,
    trx: Knex.Transaction,
  ): Promise<number> {
    const rows = () =>
      this.systemUserModel.query(trx).findOne({ email }).orderBy('id');
    const found =
      (await rows().modify(withoutPendingInvites)) ??
      (await rows().modify('active').modify(onlyPendingInvites));
    // Another company may be deleting the row right now.
    const kept =
      found &&
      (await this.systemUserModel.query(trx).findById(found.id).forUpdate());
    if (kept) return Number(kept.id);

    const created = await insertPendingAccount(email, tenantId, trx);
    return Number(created.id);
  }
}
