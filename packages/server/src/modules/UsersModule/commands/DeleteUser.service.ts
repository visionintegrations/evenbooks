import { EventEmitter2 } from '@nestjs/event-emitter';
import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ModelHasRelationsError } from '@/common/exceptions/ModelHasRelations.exception';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { VendorCredit } from '@/modules/VendorCredit/models/VendorCredit';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantUser } from '@/modules/Tenancy/TenancyModels/models/TenantUser.model';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { ITenantUserDeletedPayload } from '../Users.types';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import { ERRORS } from '../Users.constants';
import { AdminLockService } from '@/modules/ob/MemberAccess/AdminLock.service';
import { retryOnDeadlock } from '@/modules/ob/PendingInvites/retryOnDeadlock';

@Injectable()
export class DeleteUserService {
  constructor(
    @Inject(TenantUser.name)
    private readonly tenantUserModel: TenantModelProxy<typeof TenantUser>,
    private readonly eventEmitter: EventEmitter2,
    private readonly uow: UnitOfWork,
    private readonly adminLock: AdminLockService,

    @Inject(CreditNote.name)
    private readonly creditNoteModel: TenantModelProxy<typeof CreditNote>,
    @Inject(VendorCredit.name)
    private readonly vendorCreditModel: TenantModelProxy<typeof VendorCredit>,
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
    const member = await this.tenantUserModel()
      .query()
      .findById(userId)
      .withGraphFetched('role');
    // Only for an Admin: anybody else may still be accepting the invitation,
    // which holds the company's row until it is done.
    let login = this.adminLogin(member);

    // Evenbooks: read and deactivated under one lock. An invitation can't be
    // accepted after this, and the event below tells whether it was before. The
    // lock ends here: the next step locks accounts, and those go first.
    // Null, with nothing changed, when it turns out to need the company's lock.
    const deactivate = (locked: boolean) =>
      retryOnDeadlock(() =>
        this.uow.withTransaction(async (trx) => {
          // Retrieve user details or throw not found service error.
          const user = await this.tenantUserModel()
            .query(trx)
            .findById(userId)
            .forUpdate()
            .withGraphFetched('role')
            .throwIfNotFound();

          // They may have become an Admin since the read without a lock.
          if (!locked) {
            login = this.adminLogin(user);
            if (login) return null;
          }

          // Validate the delete user should not be the last active user.
          if (user.isInviteAccepted) {
            await this.validateNotLastUserDelete();
          }
          await this.validateHasNoCredits(userId, trx);
          await this.tenantUserModel()
            .query(trx)
            .findById(userId)
            .patch({ active: false });
          return user;
        }),
      );
    const deactivateAsNeeded = () => {
      const locked = !!login;
      return this.adminLock.whileAnotherAdminStays(login, () =>
        deactivate(locked),
      );
    };
    // The second time it has the lock, so it is never null.
    const tenantUser =
      (await deactivateAsNeeded()) ?? (await deactivateAsNeeded());

    // Triggers `onTenantUserDeleted` event. It throws if the system database
    // could not be changed.
    await this.eventEmitter.emitAsync(events.tenantUser.onDeleted, {
      userId,
      tenantUser,
    } as ITenantUserDeletedPayload);

    // Delete user from the storage. Only while still deactivated, which the
    // first step did for everybody: the system admin may have added the person
    // to the company again since, and they use this row then.
    const deleted = await retryOnDeadlock(async () =>
      this.tenantUserModel()
        .query()
        .findById(userId)
        .where({ active: false })
        .delete(),
    );
    // Another request may have deleted them meanwhile, and told so.
    if (deleted) {
      await this.eventEmitter.emitAsync(events.tenantUser.onRemoved, {
        userId,
        tenantUser,
      } as ITenantUserDeletedPayload);
    }
  }

  /** The login of somebody who joined and is an Admin; null for anybody else. */
  private adminLogin(user?: TenantUser): number | null {
    const isAdmin = !!user?.inviteAcceptedAt && user.role?.slug === 'admin';
    return (isAdmin && user.systemUserId) || null;
  }

  /**
   * Evenbooks: the database keeps a user that a credit note or vendor credit
   * refers to, so the last step would fail when the access is already gone.
   */
  private async validateHasNoCredits(userId: number, trx: Knex.Transaction) {
    const credits =
      (await this.creditNoteModel()
        .query(trx)
        .where({ userId })
        .resultSize()) ||
      (await this.vendorCreditModel()
        .query(trx)
        .where({ userId })
        .resultSize());

    if (credits) {
      throw new ModelHasRelationsError(
        ERRORS.USER_HAS_ASSOCIATED_TRANSACTIONS,
        'The user has associated transactions.',
      );
    }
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
