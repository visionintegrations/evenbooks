import { ServiceError } from '@/modules/Items/ServiceError';
import {
  getAccountDetailType,
  isDetailTypeAllowed,
} from './AccountDetailTypes.catalogue';

export const ACCOUNT_DETAIL_TYPE_ERRORS = {
  NOT_FOUND: 'ACCOUNT_DETAIL_TYPE_NOT_FOUND',
  NOT_ALLOWED: 'ACCOUNT_DETAIL_TYPE_NOT_ALLOWED',
};

/**
 * Throws when the detail type is unknown or not allowed for the account type.
 * An absent (null, undefined or empty) detail type is valid: the account gets its default on insert.
 */
export function validateDetailTypeOrThrow(
  detailType: string | null | undefined,
  accountType: string,
): void {
  // Empty means absent (form selects often send "").
  if (detailType === null || detailType === undefined || detailType === '')
    return;

  if (!getAccountDetailType(detailType)) {
    throw new ServiceError(
      ACCOUNT_DETAIL_TYPE_ERRORS.NOT_FOUND,
      `Unknown account detail type "${detailType}".`,
    );
  }
  if (!isDetailTypeAllowed(detailType, accountType)) {
    throw new ServiceError(
      ACCOUNT_DETAIL_TYPE_ERRORS.NOT_ALLOWED,
      `Detail type "${detailType}" cannot be used with account type "${accountType}".`,
    );
  }
}
