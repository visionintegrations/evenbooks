import { QueryBuilder } from 'objection';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';

/**
 * Evenbooks: which rows of the system `users` table are invitations nobody
 * accepted. Such a row is made `active` when the invitation is sent, so
 * `active` alone doesn't mean somebody uses the account.
 *
 * All of these hold:
 *  - it has no accept date (sign-up and Google sign-up set one too);
 *  - it is in no company: accepting is what adds the membership, and older
 *    accounts were given theirs by a migration;
 *  - it has an invitation, open or expired, or, once expired invitations are
 *    pruned, it never had a password or a Google account.
 *
 * An invited member of another company has a separate row for the invitation.
 */
const pendingInvite = (query: QueryBuilder<any, any>) => {
  query
    .whereNull('users.inviteAcceptedAt')
    .whereNotExists(
      UserTenant.query().whereColumn('user_tenants.userId', 'users.id'),
    )
    .where((either) => {
      either
        .whereExists(
          UserInvite.query().whereColumn('user_invites.userId', 'users.id'),
        )
        .orWhere((unused) => {
          unused.whereNull('users.password').whereNull('users.googleId');
        });
    });
};

/** For `SystemUser` queries: only invitations nobody accepted. */
export const onlyPendingInvites = (query: QueryBuilder<any, any>) => {
  query.where((where) => pendingInvite(where as any));
};

/** For `SystemUser` queries: leaves out invitations nobody accepted. */
export const withoutPendingInvites = (query: QueryBuilder<any, any>) => {
  query.whereNot((where) => pendingInvite(where as any));
};
