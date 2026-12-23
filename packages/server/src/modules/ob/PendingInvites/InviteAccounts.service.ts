import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';
import {
  InvitedPerson,
  invitesOf,
  onlyPendingInvites,
  withoutPendingInvites,
} from './pendingInvites';

/**
 * Evenbooks: which account an invitation leads to. An email has one account,
 * whichever companies invite it: an invitation points at the account that
 * exists, or at one unaccepted row that every inviting company shares.
 */
@Injectable()
export class InviteAccountsService {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(UserInvite.name)
    private readonly inviteModel: typeof UserInvite,

    @Inject(SystemKnexConnection)
    private readonly systemKnex: Knex,
  ) {}

  /** Replaces the company's invitation of this person with a new one. */
  async issue(
    tenantId: number,
    person: InvitedPerson,
    token: string,
  ): Promise<UserInvite> {
    return this.systemKnex.transaction(async (trx) => {
      // Deleted by id: a delete that finds nothing would lock the gap, and two
      // companies inviting at the same moment could then block each other.
      const old = await this.inviteModel
        .query(trx)
        .modify(invitesOf, tenantId, person);
      if (old.length) {
        await this.inviteModel
          .query(trx)
          .whereIn(
            'id',
            old.map(({ id }) => id),
          )
          .delete();
      }
      const userId = await this.accountToInvite(tenantId, person.email, trx);

      return this.inviteModel
        .query(trx)
        .insert({ email: person.email, tenantId, userId, token });
    });
  }

  /**
   * The account an invitation leads to, if there is one. Locks every row with
   * the invited email, so two invitations can't both become its account.
   */
  async findLogin(
    invite: Pick<UserInvite, 'userId' | 'email'>,
    trx?: Knex.Transaction,
  ): Promise<SystemUser | undefined> {
    if (trx) {
      const lock = () => this.systemUserModel.query(trx).forUpdate();
      await lock().where({ email: invite.email }).orderBy('id');
      await lock().findById(invite.userId);
    }
    const logins = () =>
      this.systemUserModel.query(trx).modify(withoutPendingInvites);

    // The account it was sent to, even if its email changed since.
    return (
      (await logins().findById(invite.userId)) ??
      (await logins().findOne({ email: invite.email }).orderBy('id'))
    );
  }

  /**
   * Takes back the company's invitation of this person. The account stays; only
   * a row that nobody ever used, and no other company invited, goes with it.
   */
  async revoke(tenantId: number, person: InvitedPerson): Promise<void> {
    await this.systemKnex.transaction(async (trx) => {
      const invites = await this.inviteModel
        .query(trx)
        .modify(invitesOf, tenantId, person)
        .forUpdate();
      const userIds = invites.map(({ userId }) => userId);
      if (person.systemUserId) userIds.push(person.systemUserId);
      if (!userIds.length) return;

      // Another company that invites them now waits for this, or is seen below.
      await this.systemUserModel
        .query(trx)
        .select('id')
        .whereIn('id', userIds)
        .orderBy('id')
        .forUpdate();
      await this.inviteModel
        .query(trx)
        .modify(invitesOf, tenantId, person)
        .delete();
      const invitedElsewhere = await this.inviteModel
        .query(trx)
        .whereIn('userId', userIds)
        .forUpdate();
      const unused = await this.systemUserModel
        .query(trx)
        .select('id')
        .whereIn('id', userIds)
        .whereNotIn(
          'id',
          invitedElsewhere.map(({ userId }) => userId),
        )
        .whereNull('password')
        .whereNull('googleId')
        .modify(onlyPendingInvites);
      await this.systemUserModel
        .query(trx)
        .whereIn(
          'id',
          unused.map(({ id }) => id),
        )
        .delete();
    });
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
    // Another company may be deleting the unused row right now.
    const kept =
      found &&
      (await this.systemUserModel.query(trx).findById(found.id).forUpdate());
    if (kept) return Number(kept.id);

    const created = await this.systemUserModel.query(trx).insert({
      email,
      active: true,
      tenantId,
      // The invitation reaches them through this email.
      verified: true,
    });
    return Number(created.id);
  }
}
