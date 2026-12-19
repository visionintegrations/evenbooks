import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { WorkspacesError } from '@/modules/EE/Workspaces/Workspaces.constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import { PlanSubscription } from '@/modules/Subscription/models/PlanSubscription';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { TenantDBManager } from '@/modules/TenantDBManager/TenantDBManager';
import { isPaidSubscription, pickNextCompany } from './CompanyDeletion.rules';

/** The rules around deleting a company. */
@Injectable()
export class CompanyDeletionService {
  private readonly logger = new Logger(CompanyDeletionService.name);

  constructor(
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(PlanSubscription.name)
    private readonly subscriptionModel: typeof PlanSubscription,
    private readonly tenantDBManager: TenantDBManager,
    private readonly suspensions: TenantSuspensionService,
  ) {}

  /**
   * Refuses while a payment provider still bills for the company.
   * @param trx - of a caller that holds the lock on the company's row. The
   * subscriptions are locked too, so a notice can't change them meanwhile.
   */
  async assertNoPaidSubscription(
    tenantId: number,
    trx: Knex.Transaction,
  ): Promise<void> {
    const subscriptions = await this.subscriptionModel
      .query(trx)
      .where({ tenantId })
      .forUpdate();
    if (subscriptions.some(isPaidSubscription)) {
      throw new ServiceError(
        WorkspacesError.WORKSPACE_HAS_ACTIVE_SUBSCRIPTION,
        'This company has an active paid subscription. Cancel the subscription, and delete the company after the paid period has ended.',
      );
    }
  }

  /**
   * Points the users whose first or default company this is to another company
   * they are a member of, or to none.
   */
  async moveUsers(tenantId: number, trx: Knex.Transaction): Promise<void> {
    // Read without a lock, and changed by id: `default_tenant_id` has no index,
    // so an update by it would lock every user.
    const users = await this.systemUserModel
      .query(trx)
      .select('id', 'tenantId', 'defaultTenantId')
      .where({ tenantId })
      .orWhere({ defaultTenantId: tenantId });
    if (!users.length) return;

    const memberships = await this.userTenantModel
      .query(trx)
      .whereIn(
        'userId',
        users.map(({ id }) => id),
      )
      .whereNot({ tenantId })
      .withGraphFetched('tenant')
      .orderBy('id', 'asc');
    const suspended = await this.suspensions.findSuspendedIds(
      [...new Set(memberships.map((row) => Number(row.tenantId)))],
      trx,
    );
    for (const user of users) {
      const companies = memberships
        .filter(({ userId }) => Number(userId) === Number(user.id))
        .map(({ tenant }) => tenant);
      await this.systemUserModel
        .query(trx)
        .findById(user.id)
        .patch({
          ...(Number(user.tenantId) === Number(tenantId) && {
            tenantId: pickNextCompany(companies, suspended),
          }),
          ...(Number(user.defaultTenantId) === Number(tenantId) && {
            defaultTenantId: null,
          }),
        });
    }
  }

  /**
   * Gives the company back to its members after a deletion that failed for
   * good. Not when its books are gone. Never throws: the caller reports why the
   * deletion failed.
   */
  async release(organizationId: string): Promise<void> {
    try {
      const tenant = await this.tenantModel.query().findOne({ organizationId });
      if (!tenant?.isDeleting) return;

      // A company that was never set up has no database to lose.
      if (
        tenant.initializedAt &&
        !(await this.tenantDBManager.databaseExists(tenant))
      ) {
        this.logger.error(
          `Company ${tenant.id} stays marked as being deleted: its database ${this.tenantDBManager.getDatabaseName(tenant)} does not exist.`,
        );
        return;
      }
      await this.tenantModel
        .query()
        .where({ id: tenant.id, isDeleting: true })
        .patch({ isDeleting: false });
      this.logger.warn(
        `The deletion of company ${tenant.id} failed. It can be used again.`,
      );
    } catch (error) {
      this.logger.error(
        `Could not restore the company ${organizationId} after its deletion failed: ${(error as Error)?.message}`,
      );
    }
  }
}
