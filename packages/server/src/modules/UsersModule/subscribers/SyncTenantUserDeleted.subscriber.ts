import { events } from '@/common/events/events';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ITenantUserDeletedPayload } from '../Users.types';
import { InviteAccountsService } from '@/modules/ob/PendingInvites/InviteAccounts.service';

@Injectable()
export class SyncTenantUserDeleteSubscriber {
  constructor(
    private readonly tenancyContext: TenancyContext,
    private readonly inviteAccounts: InviteAccountsService,
  ) {}

  /**
   * Removes the deleted member from this company in the system database: their
   * invitation, membership and API keys. A failure reaches whoever deleted
   * them, because the person may still be a member then.
   * @param {ITenantUserDeletedPayload} payload -
   */
  @OnEvent(events.tenantUser.onDeleted, { suppressErrors: false })
  async syncSystemUserOnceUserDeleted({
    tenantUser,
  }: ITenantUserDeletedPayload) {
    const tenant = await this.tenancyContext.getTenant();

    if (!tenant) {
      throw new Error('Tenant not found');
    }
    // Evenbooks: one path for members and for people who never joined, as the
    // person may be accepting the invitation at this moment.
    await this.inviteAccounts.remove(tenant.id, tenantUser, tenantUser.id);
  }
}
