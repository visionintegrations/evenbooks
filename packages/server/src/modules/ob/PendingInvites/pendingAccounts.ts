import { Knex } from 'knex';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';

/** Adds the unused account that an invitation of an unknown email leads to. */
export const insertPendingAccount = async (
  email: string,
  tenantId: number,
  trx: Knex.Transaction,
): Promise<SystemUser> =>
  SystemUser.query(trx).insert({
    email,
    active: true,
    tenantId,
    // The invitation reaches them through this email.
    verified: true,
  });

/**
 * Call this before accounts are deleted because they are in no company any
 * more. Other companies may have invited them: those invitations stay open, and
 * lead to a new account from now on.
 *
 * The caller holds the lock on the accounts, so no invitation is added to them.
 * @param tenantId - the company they leave; its own invitations stay behind.
 */
export const moveOtherInvites = async (
  userIds: number[],
  tenantId: number,
  trx: Knex.Transaction,
): Promise<void> => {
  if (!userIds.length) return;
  // With a lock, to see the ones that were added after `trx` started.
  const invites = await UserInvite.query(trx)
    .whereIn('userId', userIds)
    .whereNot({ tenantId })
    .orderBy('id')
    .forUpdate();

  const accounts = new Map<string, number>();
  for (const invite of invites) {
    const key = invite.email.toLowerCase();
    if (!accounts.has(key)) {
      const { id } = await insertPendingAccount(
        invite.email,
        invite.tenantId,
        trx,
      );
      accounts.set(key, Number(id));
    }
    await UserInvite.query(trx)
      .where({ id: invite.id })
      .patch({ userId: accounts.get(key) });
  }
};
