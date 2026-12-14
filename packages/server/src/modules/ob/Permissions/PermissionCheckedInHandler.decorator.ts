/**
 * Evenbooks: marks a route whose handler checks the caller's abilities itself
 * (for example because the subject depends on the request body). The route
 * permission inventory test accepts such routes without `@RequirePermission`.
 */
import { SetMetadata } from '@nestjs/common';

export const PERMISSION_CHECKED_IN_HANDLER = 'ob:permissionCheckedInHandler';

export const PermissionCheckedInHandler = () =>
  SetMetadata(PERMISSION_CHECKED_IN_HANDLER, true);
