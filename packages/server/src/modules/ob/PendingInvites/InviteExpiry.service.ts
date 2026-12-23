import { Inject, Injectable } from '@nestjs/common';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { UserInvite } from '@/modules/UsersModule/models/InviteUser.model';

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
   */
  async flag<T extends TenantUser>(users: T[]): Promise<T[]> {
    const pending = users.filter((user) => !user.inviteAcceptedAt);
    const open = new Set<number>();

    if (pending.length > 0) {
      const tenant = await this.tenancyContext.getTenant();
      const invites = await this.inviteModel
        .query()
        .modify('notExpired')
        .where('tenantId', tenant.id)
        .whereIn(
          'userId',
          pending.map((user) => user.systemUserId).filter(Boolean),
        )
        .select('userId');
      invites.forEach((invite) => open.add(Number(invite.userId)));
    }
    users.forEach((user) => {
      Object.assign(user, {
        isInviteExpired:
          !user.inviteAcceptedAt && !open.has(Number(user.systemUserId)),
      });
    });
    return users;
  }
}
