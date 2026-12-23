import {
  IAcceptInviteEventPayload,
  ITenantUserInactivatedPayload,
  ITenantUserActivatedPayload,
  ITenantUserDeletedPayload,
  ITenantUserEditedPayload,
} from '../Users.types';
import { OnEvent } from '@nestjs/event-emitter';
import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { events } from '@/common/events/events';
import { purgeUserAbility } from '@/modules/Roles/TenantAbilities';

@Injectable()
export class PurgeUserAbilityCacheSubscriber {
  constructor(private readonly clsService: ClsService) {}

  /**
   * Purges authorized user ability once the user mutate.
   */
  @OnEvent(events.tenantUser.onEdited)
  @OnEvent(events.tenantUser.onActivated)
  @OnEvent(events.tenantUser.onInactivated)
  @OnEvent(events.tenantUser.onDeleted)
  purgeAuthorizedUserAbility({
    tenantUser,
  }:
    | ITenantUserInactivatedPayload
    | ITenantUserActivatedPayload
    | ITenantUserDeletedPayload
    | ITenantUserEditedPayload) {
    this.purge(tenantUser.systemUserId);
  }

  /**
   * Evenbooks: somebody invited again joins with the role of the new
   * invitation, not the one that was cached before they left.
   */
  @OnEvent(events.inviteUser.acceptInvite)
  purgeJoinedUserAbility({ user }: IAcceptInviteEventPayload) {
    this.purge(user.id);
  }

  private purge(systemUserId?: number | null) {
    const organizationId = this.clsService.get<string>('organizationId');

    if (organizationId == null || systemUserId == null) {
      return;
    }
    purgeUserAbility(organizationId, systemUserId);
  }
}
