import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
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
  COMPANY_CREATE_BUSY_MESSAGE,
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

/**
 * GET_LOCK timeout in seconds: 0, so a second request never waits while it
 * holds a pool connection; it is refused at once instead.
 */
export const CREATE_LOCK_TIMEOUT_SECONDS = 0;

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

/**
 * Marks a pinned connection as unusable so the pool drops it instead of
 * handing it out again: knex's own `__knex__disposed` flag (checked by the
 * pool's validate on the next acquire), and the mysql2 `destroy()` that closes
 * the session, which makes the server free any named lock it still holds.
 */
const discardConnection = (connection: unknown): void => {
  if (!connection || typeof connection !== 'object') return;
  const c = connection as {
    __knex__disposed?: unknown;
    destroy?: () => void;
  };
  c.__knex__disposed = 'evenbooks: RELEASE_LOCK failed';
  try {
    c.destroy?.();
  } catch {
    // Already closed: the pool still drops it as disposed.
  }
};

/** First value of a `SELECT GET_LOCK(...) AS v` answer from mysql2 (`[rows, fields]`). */
const lockValue = (result: any): unknown => {
  const rows = Array.isArray(result) ? result[0] : result;
  const row = Array.isArray(rows) ? rows[0] : rows;
  return row?.v;
};

/**
 * Owned companies whose build only the queue can show: not built, not being
 * deleted and no build job recorded on the tenant row yet. When any company
 * already records a started build the user is refused without the queue.
 */
const awaitingBuild = (rows: OwnedCompanyRow[]): string[] => {
  const kept = rows.filter((row) => !row.isDeleting && !row.builtAt);
  if (kept.some((row) => !!row.buildJobId)) return [];
  return kept
    .filter((row) => !!row.organizationId)
    .map((row) => row.organizationId as string);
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
    // Cheap check first, before any lock or pinned connection. (A signed-in
    // session is already required by SignedInSessionOnlyGuard.)
    const user = await this.systemUserModel.query().findById(userId);
    this.refuseIf(companyCreationRefusal(user, 0, 0, 0));

    // The count checks and the create run under one per-user lock, so two
    // requests of the same user can't both pass the checks.
    return this.withUserLock(userId, async () => {
      await this.assertMayCreate(userId, user);
      const result = await lastValueFrom(next.handle(), {
        defaultValue: undefined,
      });
      return of(result);
    });
  }

  private refuseIf(refusal: ReturnType<typeof companyCreationRefusal>) {
    if (refusal) {
      throw new ServiceError(refusal, COMPANY_CREATION_MESSAGES[refusal]);
    }
  }

  /** Throws the reason when the user may not add a company now. */
  private async assertMayCreate(
    userId: number,
    user: SystemUser | undefined,
  ): Promise<void> {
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
    const queued = await this.queuedOrganizationIds(
      userId,
      awaitingBuild(rows),
    );
    const { ownedCount, buildingCount } = summarizeOwnedCompanies(rows, queued);

    this.refuseIf(
      companyCreationRefusal(
        user,
        ownedCount,
        buildingCount,
        maxCompaniesPerUser(),
      ),
    );
  }

  /**
   * Runs `work` while holding a MySQL named lock for the user, taken and
   * released on one pinned system-DB connection (named locks belong to a
   * connection). The lock is not waited for: when another add-a-company
   * request of the user holds it, this one is refused at once (409). The lock
   * and the connection are released in `finally`, also when `work` throws, so
   * a connection is held only for the length of one create. If RELEASE_LOCK
   * itself fails, the connection is discarded rather than reused, so the lock
   * cannot outlive the request on a pooled connection.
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
        throw new ServiceError(
          OB_COMPANIES_ERRORS.COMPANY_CREATE_BUSY,
          COMPANY_CREATE_BUSY_MESSAGE,
          null,
          HttpStatus.CONFLICT,
        );
      }
      try {
        return await work();
      } finally {
        try {
          await knex
            .raw('SELECT RELEASE_LOCK(?) AS v', [name])
            .connection(connection);
        } catch {
          // Closing the session frees the lock; the work's own outcome stands.
          discardConnection(connection);
        }
      }
    } finally {
      await knex.client.releaseConnection(connection);
    }
  }

  /**
   * Of `candidates` (this user's companies not built yet and with no build
   * recorded), those whose build job is queued or running. A new company's
   * tenant row only records the build once the worker picks the job up, so the
   * queue is read too, but only when there is such a company.
   */
  private async queuedOrganizationIds(
    userId: number,
    candidates: string[],
  ): Promise<string[]> {
    if (candidates.length === 0) return [];
    const wanted = new Set(candidates);
    try {
      const jobs = await this.buildQueue.getJobs(QUEUED_STATES);
      return jobs
        .filter((job) => Number(job?.data?.userId) === userId)
        .map((job) => String(job?.data?.organizationId ?? ''))
        .filter((organizationId) => wanted.has(organizationId));
    } catch {
      // The tenant rows alone still catch a build that has started.
      return [];
    }
  }
}
