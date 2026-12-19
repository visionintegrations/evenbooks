import {
  Injectable,
  Logger,
  NestMiddleware,
  NotFoundException,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { SystemAdminAccessService } from './SystemAdminAccess.service';

/** The error Nest raises for a route that does not exist. */
export const unknownRoute = (req: Request) =>
  new NotFoundException(`Cannot ${req.method} ${req.originalUrl}`);

/**
 * Runs before the global guards, which would answer 401 or 429: every refused
 * request gets the answer of an unknown route, also when the check fails.
 */
@Injectable()
export class SystemAdminMiddleware implements NestMiddleware {
  private readonly logger = new Logger(SystemAdminMiddleware.name);

  constructor(private readonly access: SystemAdminAccessService) {}

  async use(req: Request, _res: Response, next: NextFunction) {
    let admitted = false;
    try {
      admitted = await this.access.admit(req);
    } catch (error) {
      this.logger.error(
        `System admin access check failed: ${(error as Error)?.message}`,
      );
    }
    if (!admitted) {
      throw unknownRoute(req);
    }
    next();
  }
}
