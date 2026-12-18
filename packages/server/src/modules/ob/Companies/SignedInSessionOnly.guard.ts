import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { getAuthApiKey } from '@/modules/Auth/Auth.utils';
import { isWorkspacesRoute, OB_COMPANIES_ERRORS } from './Companies.rules';

/**
 * Evenbooks M8 (create another company): workspace routes require a signed-in
 * session. Listing, creating, deleting, activating or inactivating companies
 * and reading a build's status are account actions of the person signed in,
 * so a request authenticated with an API key is refused on every route of the
 * engine's `WorkspacesController`. Other routes are not affected.
 *
 * Registered as a global guard by `ObCompaniesModule`, so no upstream route
 * file changes.
 */
@Injectable()
export class SignedInSessionOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }
    if (!isWorkspacesRoute(context.getClass()?.name)) {
      return true;
    }
    const request = context.switchToHttp().getRequest();
    const authorization = String(request?.headers?.['authorization'] ?? '');

    if (getAuthApiKey(authorization)) {
      throw new ServiceError(
        OB_COMPANIES_ERRORS.SIGNED_IN_SESSION_REQUIRED,
        'Companies can only be listed, added or changed from a signed-in session, not with an API key.',
        null,
        HttpStatus.FORBIDDEN,
      );
    }
    return true;
  }
}
