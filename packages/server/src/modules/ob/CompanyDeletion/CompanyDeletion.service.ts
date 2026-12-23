import { Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { ApiKeyModel } from '@/modules/Auth/models/ApiKey.model';
import { WorkspacesError } from '@/modules/EE/Workspaces/Workspaces.constants';
import { DeleteWorkspaceQueueJobPayload } from '@/modules/EE/Workspaces/Workspaces.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantSuspensionService } from '@/modules/ob/TenantSuspension/TenantSuspension.service';
import {
  moveOtherInvites,
  withoutDeactivated,
} from '@/modules/ob/PendingInvites/pendingAccounts';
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
    @Inject(ApiKeyModel.name)
    private readonly apiKeyModel: typeof ApiKeyModel,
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
   * Lets go of the users of a company that is deleted in this transaction. One
   * who is a member of another company keeps their account, and starts there if
   * this was their first or default company. One who is not is deleted, as when
   * they are removed from their last company: their email could otherwise never
   * sign up or be invited again. A login that the system admin deactivated is
   * kept for that same reason.
   */
  async releaseUsers(tenantId: number, trx: Knex.Transaction): Promise<void> {
    // Read without a lock, and locked by id: `default_tenant_id` has no index,
    // so a lock by it would hold every user. Nobody can join the company
    // meanwhile, because the caller holds the lock on its row.
    const members = this.userTenantModel
      .query(trx)
      .select('userId')
      .where({ tenantId });
    const found = await this.systemUserModel
      .query(trx)
      .select('id')
      .where({ tenantId })
      .orWhere({ defaultTenantId: tenantId })
      .orWhereIn('id', members);
    if (!found.length) return;

    // Always in this order, so that two deletions wait for each other. The
    // memberships are read with a lock too: without it, the second deletion
    // would still see the ones that the first has deleted.
    const users = await this.systemUserModel
      .query(trx)
      .select('id', 'tenantId', 'defaultTenantId')
      .whereIn(
        'id',
        found.map(({ id }) => id),
      )
      .orderBy('id', 'asc')
      .forUpdate();
    const memberships = await this.userTenantModel
      .query(trx)
      .whereIn(
        'userId',
        users.map(({ id }) => id),
      )
      .whereNot({ tenantId })
      .withGraphFetched('tenant')
      .orderBy('id', 'asc')
      .forUpdate();

    const staying = new Set(memberships.map(({ userId }) => Number(userId)));
    const leaving = await withoutDeactivated(
      users.map(({ id }) => Number(id)).filter((id) => !staying.has(id)),
      trx,
    );
    await this.moveUsers(
      tenantId,
      users.filter(({ id }) => !leaving.includes(Number(id))),
      memberships,
      trx,
    );
    await this.deleteUsers(tenantId, leaving, trx);
  }

  /** Points users away from the company, to another one of theirs or to none. */
  private async moveUsers(
    tenantId: number,
    users: SystemUser[],
    memberships: UserTenant[],
    trx: Knex.Transaction,
  ): Promise<void> {
    const isCompany = (id: unknown) => Number(id) === Number(tenantId);
    const moving = users.filter(
      (user) => isCompany(user.tenantId) || isCompany(user.defaultTenantId),
    );
    if (!moving.length) return;
    const suspended = await this.suspensions.findSuspendedIds(
      [...new Set(memberships.map((row) => Number(row.tenantId)))],
      trx,
    );
    for (const user of moving) {
      const companies = memberships
        .filter(({ userId }) => Number(userId) === Number(user.id))
        .map(({ tenant }) => tenant);
      await this.systemUserModel
        .query(trx)
        .findById(user.id)
        .patch({
          ...(isCompany(user.tenantId) && {
            tenantId: pickNextCompany(companies, suspended),
          }),
          ...(isCompany(user.defaultTenantId) && { defaultTenantId: null }),
        });
    }
  }

  /**
   * Their memberships, two-step and passkeys go with them, and the invites of
   * this company. The invites of other companies stay open.
   */
  private async deleteUsers(
    tenantId: number,
    userIds: number[],
    trx: Knex.Transaction,
  ): Promise<void> {
    if (!userIds.length) return;
    await moveOtherInvites(userIds, tenantId, trx);
    await this.apiKeyModel.query(trx).whereIn('userId', userIds).delete();
    await this.systemUserModel.query(trx).whereIn('id', userIds).delete();
    this.logger.log(
      `Deleting company ${tenantId}, and the users who are in no other company: ${userIds.join(', ')}.`,
    );
  }

  /**
   * Gives the company back to its members after a deletion that failed for
   * good. Not when its books are gone. Never throws: the caller reports why the
   * deletion failed.
   * @param isAbandoned - asked while the company's row is locked. The company
   * stays marked when it answers no, or throws.
   * @param finish - what to do, under the same lock, with a company whose books
   * are gone: its deletion can only be finished.
   */
  async release(
    organizationId: string,
    isAbandoned: () => Promise<boolean> = async () => true,
    finish?: (job: DeleteWorkspaceQueueJobPayload) => Promise<void>,
  ): Promise<void> {
    try {
      const tenant = await this.tenantModel.query().findOne({ organizationId });
      if (!tenant?.isDeleting) return;

      // A company that was never set up has no database to lose. Checked before
      // the lock, because it needs a connection of its own.
      const isGone =
        !!tenant.initializedAt &&
        (await this.tenantDBManager.isDatabaseMissing(tenant));
      if (isGone && !finish) {
        this.logger.error(
          `Company ${tenant.id} stays marked as being deleted: its database ${this.tenantDBManager.getDatabaseName(tenant)} does not exist. The server queues its deletion again, unless it has done that before.`,
        );
        return;
      }
      const released = await this.tenantModel.transaction(async (trx) => {
        const locked = await this.tenantModel
          .query(trx)
          .select('id', 'isDeleting')
          .findById(tenant.id)
          .forUpdate();
        if (!locked?.isDeleting || !(await isAbandoned())) return false;
        if (isGone) {
          await finish!(await this.describeJob(tenant, trx));
          return false;
        }
        await this.tenantModel
          .query(trx)
          .findById(tenant.id)
          .patch({ isDeleting: false });
        return true;
      });
      if (released) {
        this.logger.warn(
          `The deletion of company ${tenant.id} failed. It can be used again.`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Could not restore the company ${organizationId} after its deletion failed: ${(error as Error)?.message}`,
      );
    }
  }

  /** The job that deletes the company, in the name of an owner. */
  private async describeJob(
    tenant: TenantModel,
    trx: Knex.Transaction,
  ): Promise<DeleteWorkspaceQueueJobPayload> {
    const owner = await this.userTenantModel
      .query(trx)
      .orderBy('id', 'asc')
      .findOne({ tenantId: tenant.id, role: 'owner' });
    return {
      organizationId: tenant.organizationId,
      // Nobody's id: without an owner the job is refused, and says why.
      userId: owner?.userId ?? 0,
      tenantId: tenant.id,
      databaseName: this.tenantDBManager.getDatabaseName(tenant),
    };
  }

  /**
   * Drops the database of a company whose row is gone. Does nothing when it is
   * gone already. Throws when it can't be dropped now, to be tried again.
   */
  async dropDatabase(job: DeleteWorkspaceQueueJobPayload): Promise<void> {
    const { tenantId, organizationId, databaseName } = job;
    const name = this.tenantDBManager.getDatabaseName({ organizationId });
    if (!(await this.tenantDBManager.databaseExists({ organizationId }))) {
      if (databaseName && databaseName !== name) this.logKept(job, 'renamed');
      return;
    }
    // Two ids can give one name: characters that can't be in it are left out.
    const companies = await this.tenantModel
      .query()
      .select('id', 'organizationId');
    const isInUse = companies.some(
      (company) =>
        Number(company.id) === Number(tenantId) ||
        this.tenantDBManager.getDatabaseName(company).toLowerCase() ===
          name.toLowerCase(),
    );
    if (!tenantId || databaseName !== name || isInUse) {
      this.logKept(job, isInUse ? 'in use' : 'not certain to be its own');
      return;
    }
    await this.tenantDBManager.dropDatabaseOf({ organizationId });
  }

  /** Names the database that a deletion which failed for good leaves behind. */
  async reportLeftDatabase(job: DeleteWorkspaceQueueJobPayload): Promise<void> {
    const { organizationId } = job;
    try {
      const tenant = await this.tenantModel.query().findOne({ organizationId });
      if (tenant) return;
      if (!(await this.tenantDBManager.databaseExists({ organizationId }))) {
        return;
      }
    } catch (error) {
      const name = this.tenantDBManager.getDatabaseName(job);
      this.logger.error(
        `The deletion of company ${organizationId} failed, and it can't be read whether the company and its database ${name} still exist: ${(error as Error)?.message}`,
      );
      return;
    }
    this.logKept(job, 'could not be dropped');
  }

  private logKept(job: DeleteWorkspaceQueueJobPayload, why: string): void {
    const name = this.tenantDBManager.getDatabaseName(job);
    const names = [...new Set([name, job.databaseName ?? name])].join(' or ');
    this.logger.error(
      `The database ${names} of the deleted company ${job.tenantId ?? job.organizationId} was not dropped (${why}). Check it, and drop it by hand if nothing uses it.`,
    );
  }
}
