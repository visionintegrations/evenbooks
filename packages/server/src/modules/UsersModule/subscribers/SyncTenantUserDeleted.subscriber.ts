import { events } from '@/common/events/events';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { ITenantUserDeletedPayload } from '../Users.types';
import { UserInvite } from '../models/InviteUser.model';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';

@Injectable()
export class SyncTenantUserDeleteSubscriber {
  constructor(
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,

    @Inject(UserInvite.name)
    private readonly userInviteModel: typeof UserInvite,

    @Inject(SystemKnexConnection)
    private readonly systemKnex: Knex,

    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,

    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,

    private readonly tenancyContext: TenancyContext,
  ) {}

  /**
   * Removes the deleted member from this company in the system database.
   *
   * In one transaction: the member's pending invites and API keys for this
   * company are removed, and so is their membership of this company. The
   * system user itself is deleted only once it belongs to no company at all,
   * together with any API keys and invites it still has.
   * @param {ITenantUserDeletedPayload} payload -
   */
  @OnEvent(events.tenantUser.onDeleted)
  async syncSystemUserOnceUserDeleted({
    tenantUser,
  }: ITenantUserDeletedPayload) {
    const systemUserId = tenantUser.systemUserId;

    if (!systemUserId) {
      return;
    }
    const tenant = await this.tenancyContext.getTenant();

    if (!tenant) {
      throw new Error('Tenant not found');
    }
    await this.systemKnex.transaction(async (trx) => {
      // Revoke the pending invite tokens of the deleted user in this company.
      await this.userInviteModel
        .query(trx)
        .where({ userId: systemUserId, tenantId: tenant.id })
        .delete();

      // Remove the user's API keys for this company.
      await this.apiKeyModel
        .query(trx)
        .where({ userId: systemUserId, tenantId: tenant.id })
        .delete();

      // Remove the user's membership of this company.
      await this.userTenantModel
        .query(trx)
        .where({ userId: systemUserId, tenantId: tenant.id })
        .delete();

      const remaining = await this.userTenantModel
        .query(trx)
        .where('userId', systemUserId)
        .resultSize();

      if (remaining > 0) {
        return;
      }
      // The user belongs to no company any more: delete them entirely.
      await this.userInviteModel
        .query(trx)
        .where('userId', systemUserId)
        .delete();
      await this.apiKeyModel.query(trx).where('userId', systemUserId).delete();
      await this.systemUserModel.query(trx).where('id', systemUserId).delete();
    });
  }
}
