import { EventEmitter2 } from '@nestjs/event-emitter';
import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { ITenantUserDeletedPayload } from '../Users.types';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../Users.constants';
import { retryOnDeadlock } from '@/modules/ob/PendingInvites/retryOnDeadlock';

@Injectable()
export class DeleteUserService {
  constructor(
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    private readonly eventEmitter: EventEmitter2,
    private readonly uow: UnitOfWork,
  ) {}

  /**
   * Deletes the given user id.
   *
   * Evenbooks: in three steps, as two databases can't be saved as one. The user
   * is deactivated, leaves the system database, and is deleted here last. When a
   * step fails they have no access, and deleting them again does the rest.
   * @param {number} userId - User id.
   */
  async deleteUser(userId: number): Promise<void> {
    // Evenbooks: read and deactivated under one lock. An invitation can't be
    // accepted after this, and the event below tells whether it was before. The
    // lock ends here: the next step locks accounts, and those go first.
    const tenantUser = await retryOnDeadlock(() =>
      this.uow.withTransaction(async (trx) => {
        // Retrieve user details or throw not found service error.
        const user = await this.tenantUserModel()
          .query(trx)
          .findById(userId)
          .forUpdate()
          .throwIfNotFound();

        // Validate the delete user should not be the last active user.
        if (user.isInviteAccepted) {
          await this.validateNotLastUserDelete();
        }
        await this.tenantUserModel()
          .query(trx)
          .findById(userId)
          .patch({ active: false });
        return user;
      }),
    );
    // Triggers `onTenantUserDeleted` event. It throws if the system database
    // could not be changed.
    await this.eventEmitter.emitAsync(events.tenantUser.onDeleted, {
      userId,
      tenantUser,
    } as ITenantUserDeletedPayload);

    // Delete user from the storage.
    await this.tenantUserModel().query().findById(userId).delete();
  }

  /**
   * Validate the delete user should not be the last user.
   * @param {number} tenantId
   */
  private async validateNotLastUserDelete() {
    const inviteAcceptedUsers = await this.tenantUserModel()
      .query()
      .select(['id'])
      .whereNotNull('invite_accepted_at');

    if (inviteAcceptedUsers.length === 1) {
      throw new ServiceError(ERRORS.CANNOT_DELETE_LAST_USER);
    }
  }
}
