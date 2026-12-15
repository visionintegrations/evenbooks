import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ClsService } from 'nestjs-cls';
import { lastValueFrom, Observable, of } from 'rxjs';
import { ServiceError } from '@/modules/Items/ServiceError';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { OrganizationBuildQueue } from '@/modules/Organization/Organization.types';
import { SystemKnexConnection } from '@/modules/System/SystemDB/SystemDB.constants';
import {
  COMPANY_CREATION_MESSAGES,
  companyCreationRefusal,
  isCreateCompanyRoute,
  maxCompaniesPerUser,
  OB_COMPANIES_ERRORS,
  OwnedCompanyRow,
  summarizeOwnedCompanies,
} from './Companies.rules';

/** The part of the BullMQ queue this interceptor reads. */
export interface BuildQueueReader {
  getJobs(types: string[]): Promise<Array<{ data?: any } | undefined>>;
}

const QUEUED_STATES = ['waiting', 'delayed', 'prioritized', 'paused', 'active'];

/** Seconds a second add-a-company request of the same user waits for the first. */
export const CREATE_LOCK_TIMEOUT_SECONDS = 10;

export const createLockName = (userId: number) =>
  `evenbooks_company_create_${userId}`;

/** The part of the system Knex instance the per-user lock needs. */
export interface LockKnex {
  client: {
    acquireConnection(): Promise<unknown>;
    releaseConnection(connection: unknown): Promise<unknown>;
  };
  raw(
    sql: string,
    bindings: unknown[],
  ): { connection(connection: unknown): PromiseLike<unknown> };
}

/** First value of a `SELECT GET_LOCK(...) AS v` answer from mysql2 (`[rows, fields]`). */
const lockValue = (result: any): unknown => {
  const rows = Array.isArray(result) ? result[0] : result;
  const row = Array.isArray(rows) ? rows[0] : rows;
  return row?.v;
};

/**
 * Evenbooks M8 (create another company): before `POST /workspaces` runs, the
 * signed-in user must have a confirmed email, own fewer companies than
 * `EVENBOOKS_MAX_COMPANIES_PER_USER` (default 25, 0 = no limit) and have no
 * other company still being built. Only creation is limited: every other route
 * (listing, switching, build status, retrying a build) works whatever the
 * number of companies the user owns.
 *
 * An interceptor runs after the authentication guards, so the user is known,
 * and it can hold the per-user lock across the check and the create.
 */
@Injectable()
export class CompanyCreationPolicyInterceptor implements NestInterceptor {
  constructor(
    private readonly cls: ClsService,
    @Inject(SystemUser.name)
    private readonly systemUserModel: typeof SystemUser,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @InjectQueue(OrganizationBuildQueue)
    private readonly buildQueue: BuildQueueReader,
    @Inject(SystemKnexConnection)
    private readonly systemKnex: LockKnex,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest();
    if (
      !isCreateCompanyRoute(
        context.getClass()?.name,
        context.getHandler()?.name,
        request?.method,
      )
    ) {
      return next.handle();
    }
    const userId = Number(this.cls.get('userId'));
    // The check and the create run under one per-user lock, so two requests
    // of the same user are decided one after the other: the second one sees
    // the company the first one added.
    return this.withUserLock(userId, async () => {
      await this.assertMayCreate(userId);
      const result = await lastValueFrom(next.handle(), {
        defaultValue: undefined,
      });
      return of(result);
    });
  }

  /** Throws the reason when the user may not add a company now. */
  private async assertMayCreate(userId: number): Promise<void> {
    const user = await this.systemUserModel.query().findById(userId);
    const owned = (await this.userTenantModel
      .query()
      .where('userId', userId)
      .where('role', 'owner')
      .withGraphFetched('tenant')) as UserTenant[];
    const rows: OwnedCompanyRow[] = owned
      .filter((membership) => !!membership.tenant)
      .map((membership) => ({
        organizationId: membership.tenant.organizationId,
        isDeleting: membership.tenant.isDeleting,
        builtAt: membership.tenant.builtAt,
        buildJobId: membership.tenant.buildJobId,
      }));
    const queued = await this.queuedOrganizationIds(userId);
    const { ownedCount, buildingCount } = summarizeOwnedCompanies(rows, queued);

    const refusal = companyCreationRefusal(
      user,
      ownedCount,
      buildingCount,
      maxCompaniesPerUser(),
    );
    if (refusal) {
      throw new ServiceError(refusal, COMPANY_CREATION_MESSAGES[refusal]);
    }
  }

  /**
   * Runs `work` while holding a MySQL named lock for the user, taken and
   * released on one pinned system-DB connection (named locks belong to a
   * connection). Released in `finally`, also when `work` throws. A request
   * that cannot get the lock in time is answered like a build in progress.
   */
  private async withUserLock<T>(
    userId: number,
    work: () => Promise<T>,
  ): Promise<T> {
    const knex = this.systemKnex;
    const connection = await knex.client.acquireConnection();
    const name = createLockName(userId);
    try {
      const got = lockValue(
        await knex
          .raw('SELECT GET_LOCK(?, ?) AS v', [
            name,
            CREATE_LOCK_TIMEOUT_SECONDS,
          ])
          .connection(connection),
      );
      if (Number(got) !== 1) {
        const code = OB_COMPANIES_ERRORS.COMPANY_BUILD_IN_PROGRESS;
        throw new ServiceError(code, COMPANY_CREATION_MESSAGES[code]);
      }
      try {
        return await work();
      } finally {
        await knex
          .raw('SELECT RELEASE_LOCK(?) AS v', [name])
          .connection(connection);
      }
    } finally {
      await knex.client.releaseConnection(connection);
    }
  }

  /**
   * Companies of this user whose build job is queued or running. A new
   * company's tenant row only records the build once the worker picks the job
   * up, so the queue is read too.
   */
  private async queuedOrganizationIds(userId: number): Promise<string[]> {
    try {
      const jobs = await this.buildQueue.getJobs(QUEUED_STATES);
      return jobs
        .filter((job) => Number(job?.data?.userId) === userId)
        .map((job) => String(job?.data?.organizationId ?? ''))
        .filter(Boolean);
    } catch {
      // The tenant rows alone still catch a build that has started.
      return [];
    }
  }
}
