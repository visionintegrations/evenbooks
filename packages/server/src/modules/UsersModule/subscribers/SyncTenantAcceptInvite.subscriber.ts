import { pick } from 'lodash';
import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { events } from '@/common/events/events';
import { IAcceptInviteEventPayload } from '../Users.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../Users.constants';
import { retryOnDeadlock } from '@/modules/ob/PendingInvites/retryOnDeadlock';

@Injectable()
export class SyncTenantAcceptInviteSubscriber {
  constructor(
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
  ) {}

  /**
   * Syncs accept invite to tenant user.
   *
   * Evenbooks: this decides whether the company still wants them. It throws if
   * not, and the membership is not saved then.
   * @param {IAcceptInviteEventPayload} payload -
   */
  @OnEvent(events.inviteUser.acceptInvite, { suppressErrors: false })
  async syncTenantAcceptInvite(payload: IAcceptInviteEventPayload) {
    const { inviteToken, user } = payload;
    // Evenbooks: found by email, as the tenant user isn't linked to an account
    // before this. Older invitations are, and may have had their email edited.
    const pending = () =>
      this.tenantUserModel()
        .query()
        .whereNull('inviteAcceptedAt')
        .where({ active: true });
    const tenantUser =
      (await pending().findOne({ email: inviteToken.email })) ??
      (await pending().findOne({ systemUserId: inviteToken.userId }));
    // Checked again as it is saved: they may be removed at this moment.
    const joined =
      tenantUser &&
      (await retryOnDeadlock(async () =>
        pending()
          .where({ id: tenantUser.id })
          .patch({
            ...pick(user, ['firstName', 'lastName', 'email']),
            systemUserId: user.id,
            inviteAcceptedAt: new Date(),
          }),
      ));
    if (!joined) {
      throw new ServiceError(ERRORS.INVITE_TOKEN_INVALID);
    }
    payload.undo = () => this.undoAcceptInvite(tenantUser, user.id);
  }

  /**
   * Evenbooks: makes the user an invited one again, as they were. Whether they
   * are active stays, so somebody who is being removed doesn't come back.
   */
  private async undoAcceptInvite(before: TenantUser, systemUserId: number) {
    await retryOnDeadlock(async () =>
      this.tenantUserModel()
        .query()
        .where({ id: before.id, systemUserId })
        .whereNotNull('inviteAcceptedAt')
        .patch({
          ...pick(before, ['firstName', 'lastName', 'email', 'systemUserId']),
          inviteAcceptedAt: null,
        }),
    );
  }
}
