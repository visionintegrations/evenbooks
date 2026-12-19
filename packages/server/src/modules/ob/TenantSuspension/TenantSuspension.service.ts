import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Knex } from 'knex';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';

export const TENANT_SUSPENSION_ERRORS = {
  SUSPENDED: 'COMPANY_SUSPENDED',
  UNAVAILABLE: 'COMPANY_STATUS_UNAVAILABLE',
};

/** Emitted after a company is suspended, with its tenant id. */
export const TENANT_SUSPENDED_EVENT = 'ob.tenant.suspended';

export interface TenantSuspendedPayload {
  tenantId: number;
}

/** What the operator sees of a suspension. */
export interface TenantSuspension {
  suspendedAt: Date;
  reason: string;
}

const refusal = (status: HttpStatus, code: string, message: string) =>
  new HttpException(
    { statusCode: status, message, code, errors: [{ type: code, message }] },
    status,
  );

const suspended = () =>
  refusal(
    HttpStatus.FORBIDDEN,
    TENANT_SUSPENSION_ERRORS.SUSPENDED,
    'This company is suspended. Contact the operator of this server.',
  );

const describe = (row: ObTenantSuspension): TenantSuspension => ({
  suspendedAt: row.suspendedAt,
  reason: row.reason,
});

/**
 * Whether a company is suspended by the operator. Read from the system
 * database on every call, never cached, so a change applies to the next
 * request. When it can't be read, the request is refused.
 */
@Injectable()
export class TenantSuspensionService {
  private readonly logger = new Logger(TenantSuspensionService.name);

  constructor(
    @Inject(ObTenantSuspension.name)
    private readonly suspensionModel: typeof ObTenantSuspension,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  /**
   * Suspends a company. One that is suspended already keeps its first date and
   * reason. A deletion that waits or is about to start is cancelled: after a
   * reactivation the owner has to ask again. The caller holds a lock on the
   * company's row, as `DeleteWorkspaceService` does while it deletes.
   * @returns whether a deletion was cancelled.
   */
  async suspend(
    tenantId: number,
    { by, reason }: { by: number; reason: string },
    trx: Knex.Transaction,
  ): Promise<{ deletionCancelled: boolean }> {
    if (!(await this.find(tenantId, trx))) {
      await this.suspensionModel
        .query(trx)
        .insert({ tenantId, suspendedBy: by, suspendedAt: new Date(), reason });
    }
    const cancelled = await this.tenantModel
      .query(trx)
      .where({ id: tenantId, isDeleting: true })
      .patch({ isDeleting: false });
    return { deletionCancelled: cancelled > 0 };
  }

  async reactivate(tenantId: number, trx: Knex.Transaction): Promise<void> {
    await this.suspensionModel.query(trx).where({ tenantId }).delete();
  }

  async find(
    tenantId: number,
    trx?: Knex.Transaction,
  ): Promise<TenantSuspension | null> {
    const row = await this.suspensionModel.query(trx).findOne({ tenantId });
    return row ? describe(row) : null;
  }

  /** Every suspended company, by tenant id. */
  async findAll(): Promise<Map<number, TenantSuspension>> {
    const rows = await this.suspensionModel.query();
    return new Map(rows.map((row) => [Number(row.tenantId), describe(row)]));
  }

  async assertOrganizationNotSuspended(organizationId: string): Promise<void> {
    if (await this.isOrganizationSuspended(organizationId)) throw suspended();
  }

  /** Throws when it can't be read, so a caller never takes that for "no". */
  async isOrganizationSuspended(organizationId: string): Promise<boolean> {
    // The database compares the id, the same way as the membership check.
    const suspension = await this.read(() =>
      this.suspensionModel
        .query()
        .select('id')
        .whereIn(
          'tenantId',
          this.tenantModel.query().select('id').where({ organizationId }),
        )
        .first(),
    );
    return !!suspension;
  }

  /** The companies a scheduled scan may work on. Throws when it can't be read. */
  async withoutSuspended<T extends { id: number }>(tenants: T[]): Promise<T[]> {
    const ids = await this.findSuspendedIds(tenants.map(({ id }) => id));
    return tenants.filter(({ id }) => !ids.has(Number(id)));
  }

  /** With `trx` when the caller is in a transaction: it needs no second connection. */
  async assertTenantNotSuspended(
    tenantId: number,
    trx?: Knex.Transaction,
  ): Promise<void> {
    const ids = await this.findSuspendedIds([tenantId], trx);
    if (ids.size) throw suspended();
  }

  /** Which of these companies are suspended. */
  async findSuspendedIds(
    tenantIds: number[],
    trx?: Knex.Transaction,
  ): Promise<Set<number>> {
    if (!tenantIds.length) return new Set();
    const rows = await this.read(() =>
      this.suspensionModel
        .query(trx)
        .select('tenantId')
        .whereIn('tenantId', tenantIds),
    );
    return new Set(rows.map((row) => Number(row.tenantId)));
  }

  private async read<T>(query: () => PromiseLike<T>): Promise<T> {
    try {
      return await query();
    } catch (error) {
      this.logger.error(
        `Could not read whether a company is suspended: ${(error as Error)?.message}`,
      );
      throw refusal(
        HttpStatus.SERVICE_UNAVAILABLE,
        TENANT_SUSPENSION_ERRORS.UNAVAILABLE,
        'This company cannot be opened right now. Try again later.',
      );
    }
  }
}
