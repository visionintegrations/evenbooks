import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { from, Observable } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { UserTenant } from '@/modules/System/models/UserTenant.model';

const plain = (row: any) =>
  row && typeof row.toJSON === 'function' ? row.toJSON() : row;

/**
 * Adds `isOwner` (`is_owner` on the wire) to each row of a users list: true
 * for the system user whose `user_tenants.role` is `owner` in this company.
 * Pure, for unit tests.
 */
export function withOwnerFlag(rows: unknown, ownerIds: Set<number>): unknown {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => {
    const value = plain(row);
    if (!value || typeof value !== 'object') return value;
    const systemUserId = value.systemUserId ?? value.system_user_id;
    return {
      ...value,
      isOwner: systemUserId != null && ownerIds.has(Number(systemUserId)),
    };
  });
}

/**
 * Evenbooks M8 P5a (E3): marks the company owner in `GET /api/users`.
 */
@Injectable()
export class OwnerFlagInterceptor implements NestInterceptor {
  constructor(
    private readonly cls: ClsService,
    @Inject(UserTenant.name)
    private readonly userTenantModel: typeof UserTenant,
    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(mergeMap((rows) => from(this.flag(rows))));
  }

  private async flag(rows: unknown): Promise<unknown> {
    const organizationId = this.cls.get<string>('organizationId');
    const tenant = organizationId
      ? await this.tenantModel.query().findOne({ organizationId })
      : undefined;
    const owners = tenant
      ? await this.userTenantModel
          .query()
          .where({ tenantId: tenant.id, role: 'owner' })
          .select('userId')
      : [];
    return withOwnerFlag(rows, new Set(owners.map((o) => Number(o.userId))));
  }
}
