import { Inject, Injectable } from '@nestjs/common';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';
import { hideAccountOfPending } from './pendingInvites';

/** The database compares emails without case; so does this. */
const emailKey = (email?: string | null) => (email ?? '').toLowerCase();

@Injectable()
export class InviteExpiryService {
  constructor(
    @Inject(UserInvite.name)
    private readonly inviteModel: typeof UserInvite,
    private readonly tenancyContext: TenancyContext,
  ) {}

  /**
   * Adds `isInviteExpired` to users of the current company: true when the
   * invitation is unaccepted and no link that still works is left. The same
   * `notExpired` rule decides whether a link is accepted.
   *
   * Leaves the account link out of the pending ones.
   */
  async flag<T extends TenantUser>(users: T[]): Promise<T[]> {
    const pending = users.filter((user) => !user.inviteAcceptedAt);
    const open = { emails: new Set<string>(), userIds: new Set<number>() };

    if (pending.length > 0) {
      const tenant = await this.tenancyContext.getTenant();
      const invites = await this.inviteModel
        .query()
        .modify('notExpired')
        .where('tenantId', tenant.id)
        .select('userId', 'email');
      invites.forEach((invite) => {
        open.emails.add(emailKey(invite.email));
        open.userIds.add(Number(invite.userId));
      });
    }
    const isOpen = (user: T) =>
      open.emails.has(emailKey(user.email)) ||
      (!!user.systemUserId && open.userIds.has(Number(user.systemUserId)));

    users.forEach((user) => {
      Object.assign(user, {
        isInviteExpired: !user.inviteAcceptedAt && !isOpen(user),
      });
      hideAccountOfPending(user);
    });
    return users;
  }
}
