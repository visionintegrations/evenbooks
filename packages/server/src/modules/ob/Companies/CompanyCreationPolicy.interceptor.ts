import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ClsService } from 'nestjs-cls';
import { Observable } from 'rxjs';
import { ServiceError } from '@/modules/Items/ServiceError';
import { SystemUser } from '@/modules/System/models/SystemUser';
import { UserTenant } from '@/modules/System/models/UserTenant.model';
import { OrganizationBuildQueue } from '@/modules/Organization/Organization.types';
import {
  COMPANY_CREATION_MESSAGES,
  companyCreationRefusal,
  isCreateCompanyRoute,
  maxCompaniesPerUser,
  OwnedCompanyRow,
  summarizeOwnedCompanies,
} from './Companies.rules';

/** The part of the BullMQ queue this interceptor reads. */
export interface BuildQueueReader {
  getJobs(types: string[]): Promise<Array<{ data?: any } | undefined>>;
}

const QUEUED_STATES = ['waiting', 'delayed', 'prioritized', 'paused', 'active'];

/**
 * Evenbooks M8 (create another company): before `POST /workspaces` runs, the
 * signed-in user must have a confirmed email, own fewer companies than
 * `EVENBOOKS_MAX_COMPANIES_PER_USER` (default 25, 0 = no limit) and have no
 * other company still being built. Only creation is limited: every other route
 * (listing, switching, build status, retrying a build) works whatever the
 * number of companies the user owns.
 *
 * An interceptor runs after the authentication guards, so the user is known.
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
    return next.handle();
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
