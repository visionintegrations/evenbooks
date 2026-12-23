import { Inject, Injectable } from '@nestjs/common';
import {
  ITenantUserActivatedPayload,
  ITenantUserEditedPayload,
  ITenantUserInactivatedPayload,
} from '../Users.types';
import { OnEvent } from '@nestjs/event-emitter';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { InviteAccountsService } from '@/modules/ob/PendingInvites/InviteAccounts.service';
import { events } from '@/common/events/events';

@Injectable()
export class SyncTenantUserMutateSubscriber {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    private readonly tenancyContext: TenancyContext,
    private readonly inviteAccounts: InviteAccountsService,
  ) {}

  /**
   * Evenbooks: the companies of the account behind this tenant user, or none
   * when they haven't joined this company. A company must not change the
   * account of somebody it only invited.
   */
  private async companiesOfMember(
    tenantId: number,
    systemUserId?: number | null,
  ): Promise<number[]> {
    if (!systemUserId) return [];
    const memberships = await this.userTenantModel
      .query()
      .where({ userId: systemUserId });
    const ids = memberships.map((row) => Number(row.tenantId));
    return ids.includes(Number(tenantId)) ? ids : [];
  }

  /**
   * Changes the account while this company is its only one. The database checks
   * that again, as the person may be joining another company right now.
   */
  private async patchOwnAccount(
    tenantId: number,
    systemUserId: number,
    values: Partial<SystemUser>,
  ): Promise<void> {
    await this.systemUserModel
      .query()
      .where('id', systemUserId)
      .whereNotExists(
        UserTenant.query()
          .whereColumn('user_tenants.userId', 'users.id')
          .whereNot('user_tenants.tenantId', tenantId),
      )
      .patch(values);
  }

  /**
   * @param {ITenantUserEditedPayload} payload
   */
  @OnEvent(events.tenantUser.onEdited)
  async syncSystemUserOnceEdited({
    tenantUser,
    oldTenantUser,
  }: ITenantUserEditedPayload) {
    const { id: tenantId } = await this.tenancyContext.getTenant();
    const companies = await this.companiesOfMember(
      tenantId,
      tenantUser.systemUserId,
    );
    if (!companies.length) {
      // The link sent to the old email must not let its reader in.
      if (oldTenantUser.email !== tenantUser.email) {
        await this.inviteAccounts.revoke(tenantId, oldTenantUser);
      }
      return;
    }
    // Whoever sets the email can reset the password, so one company alone
    // doesn't decide it for an account that others share.
    if (companies.length > 1) {
      return;
    }
    await this.patchOwnAccount(tenantId, tenantUser.systemUserId, {
      firstName: tenantUser.firstName,
      lastName: tenantUser.lastName,
      email: tenantUser.email,
    });
  }

  /**
   * Syncs activate system user.
   * @param {ITenantUserInactivatedPayload} payload -
   */
  @OnEvent(events.tenantUser.onActivated)
  async syncSystemUserOnceActivated({
    tenantUser,
  }: ITenantUserInactivatedPayload) {
    const { id: tenantId } = await this.tenancyContext.getTenant();
    const companies = await this.companiesOfMember(
      tenantId,
      tenantUser.systemUserId,
    );
    // Each company decides about its own access (`MemberAccessGuard`), and about
    // the account only while no other company shares it.
    if (companies.length !== 1) {
      return;
    }
    await this.patchOwnAccount(tenantId, tenantUser.systemUserId, {
      active: true,
    });
  }

  /**
   * Syncs inactivate system user.
   * @param {ITenantUserActivatedPayload} payload -
   */
  @OnEvent(events.tenantUser.onInactivated)
  async syncSystemUserOnceInactivated({
    tenantUser,
  }: ITenantUserActivatedPayload) {
    const { id: tenantId } = await this.tenancyContext.getTenant();
    const companies = await this.companiesOfMember(
      tenantId,
      tenantUser.systemUserId,
    );
    if (!companies.length) {
      await this.inviteAccounts.revoke(tenantId, tenantUser);
      return;
    }
    if (companies.length > 1) {
      return;
    }
    await this.patchOwnAccount(tenantId, tenantUser.systemUserId, {
      active: false,
    });
  }
}
