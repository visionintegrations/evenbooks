import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Inject, Injectable } from '@nestjs/common';
import {
  IUserInvitedEventPayload,
  IUserInviteResendEventPayload,
  IUserInviteTenantSyncedEventPayload,
} from '../Users.types';
import { events } from '@/common/events/events';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { InviteAccountsService } from '@/modules/ob/PendingInvites/InviteAccounts.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';

@Injectable()
export class SyncSystemSendInviteSubscriber {
  constructor(
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,

    private readonly inviteAccounts: InviteAccountsService,
    private readonly eventEmitter: EventEmitter2,
    private readonly tenancyContext: TenancyContext,
  ) {}

  /**
   * Syncs send invite to system user.
   * @param {IUserInvitedEventPayload} payload -
   */
  @OnEvent(events.inviteUser.sendInvite)
  async syncSendInviteSystem({
    inviteToken,
    user,
    invitingUser,
  }: IUserInvitedEventPayload) {
    // Evenbooks: the company the invite is sent from (the request's
    // organization), not the inviter's first company.
    const tenantId = (await this.tenancyContext.getTenant()).id;

    // Evenbooks: the tenant user is linked to the account only once the
    // invitation is accepted, so the company can't tell whether it existed.
    const invite = await this.inviteAccounts.issue(tenantId, user, inviteToken);
    // Triggers `onUserSendInviteTenantSynced` event.
    await this.eventEmitter.emitAsync(
      events.inviteUser.sendInviteTenantSynced,
      {
        invite,
        user,
        invitingUser,
      } as IUserInviteTenantSyncedEventPayload,
    );
  }

  /**
   * Syncs resend invite to system user.
   * @param {IUserInviteResendEventPayload} payload -
   */
  @OnEvent(events.inviteUser.resendInvite)
  async syncResendInviteSystemUser({
    inviteToken,
    user,
  }: IUserInviteResendEventPayload) {
    // Evenbooks: the company the invite is sent from (the request's
    // organization), not the inviter's first company.
    const tenantId = (await this.tenancyContext.getTenant()).id;

    // Replaces the invite tokens of this person in this company.
    const invite = await this.inviteAccounts.issue(tenantId, user, inviteToken);
    // Evenbooks: the resend limit counts from the latest mail, not the first.
    await this.tenantUserModel()
      .query()
      .findById(user.id)
      .patch({ invitedAt: new Date() });

    // Evenbooks: mail the new link. Upstream only replaced the token, so the
    // old link stopped working and the invited person received nothing.
    const authorizedUser = await this.tenancyContext.getSystemUser();
    const invitingUser = await this.tenantUserModel()
      .query()
      .findOne({ systemUserId: authorizedUser.id });

    await this.eventEmitter.emitAsync(
      events.inviteUser.sendInviteTenantSynced,
      {
        invite,
        user,
        invitingUser,
      } as IUserInviteTenantSyncedEventPayload,
    );
  }
}
