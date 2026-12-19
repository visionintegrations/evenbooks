import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { unknownRoute } from './SystemAdmin.middleware';
import { SystemAdminAccessService } from './SystemAdminAccess.service';
import { SystemAdminAuditService } from './SystemAdminAudit.service';

const SYSTEM_ADMIN_ACTION = 'SYSTEM_ADMIN_ACTION';

/** The name of the route's action in the audit. Required on every route. */
export const SystemAdminAction = (action: string) =>
  SetMetadata(SYSTEM_ADMIN_ACTION, action);

/**
 * Backstop on the controller: refuses a request the middleware did not let
 * in, and records each use before the route runs.
 */
@Injectable()
export class SystemAdminGuard implements CanActivate {
  private readonly logger = new Logger(SystemAdminGuard.name);

  constructor(
    private readonly access: SystemAdminAccessService,
    private readonly audit: SystemAdminAuditService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const actor = this.access.getActor(req);
    const action = this.reflector.get<string>(
      SYSTEM_ADMIN_ACTION,
      context.getHandler(),
    );
    if (!actor || !action) {
      throw unknownRoute(req);
    }
    try {
      await this.audit.recordUse(actor, action);
    } catch (error) {
      this.logger.error(
        `Could not record a system admin action: ${(error as Error)?.message}`,
      );
      throw unknownRoute(req);
    }
    return true;
  }
}
