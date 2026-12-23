import { pick } from 'lodash';
import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { events } from '@/common/events/events';
import { IAcceptInviteEventPayload } from '../Users.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../Users.constants';

@Injectable()
export class SyncTenantAcceptInviteSubscriber {
  constructor(
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
  ) {}

  /**
   * Syncs accept invite to tenant user.
   * @param {IAcceptInviteEventPayload} payload -
   */
  @OnEvent(events.inviteUser.acceptInvite)
  async syncTenantAcceptInvite({
    inviteToken,
    user,
  }: IAcceptInviteEventPayload) {
    // Evenbooks: found by email, as the tenant user isn't linked to an account
    // before this. Older invitations are, and may have had their email edited.
    const pending = () =>
      this.tenantUserModel().query().whereNull('inviteAcceptedAt');
    const tenantUser =
      (await pending().findOne({ email: inviteToken.email })) ??
      (await pending().findOne({ systemUserId: inviteToken.userId }));
    if (!tenantUser) {
      throw new ServiceError(ERRORS.USER_NOT_FOUND);
    }
    await this.tenantUserModel()
      .query()
      .findById(tenantUser.id)
      .patch({
        ...pick(user, ['firstName', 'lastName', 'email']),
        systemUserId: user.id,
        inviteAcceptedAt: new Date(),
      });
  }
}
