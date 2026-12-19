import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { ObTenantSuspension } from './models/ObTenantSuspension.model';

export const TENANT_SUSPENSION_ERRORS = {
  SUSPENDED: 'COMPANY_SUSPENDED',
  UNAVAILABLE: 'COMPANY_STATUS_UNAVAILABLE',
};

const refusal = (status: HttpStatus, code: string, message: string) =>
  new HttpException(
    { statusCode: status, message, code, errors: [{ type: code, message }] },
    status,
  );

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

  async assertOrganizationNotSuspended(organizationId: string): Promise<void> {
    let suspension: ObTenantSuspension | undefined;
    try {
      // The database compares the id, the same way as the membership check.
      suspension = await this.suspensionModel
        .query()
        .select('id')
        .whereIn(
          'tenantId',
          this.tenantModel.query().select('id').where({ organizationId }),
        )
        .first();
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
    if (suspension) {
      throw refusal(
        HttpStatus.FORBIDDEN,
        TENANT_SUSPENSION_ERRORS.SUSPENDED,
        'This company is suspended. Contact the operator of this server.',
      );
    }
  }
}
