import type { Ability } from '@casl/ability';
import type { Request } from 'express';
import {
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { getAuthApiKey } from '@/modules/Auth/Auth.utils';

/**
 * Whether the caller may see sign-in and security events in the audit log.
 * Keep this the same as `GET /ob/security/events`: a signed-in administrator
 * (`manage all`), never an API key.
 */
export function maySeeSecurityEvents(
  request: Request & { ability?: Ability },
): boolean {
  const authorization = request.headers?.authorization ?? '';
  return (
    request.ability?.can('manage', 'all') === true &&
    !getAuthApiKey(authorization)
  );
}

/** The page size when the request has none. */
export const DEFAULT_AUDIT_LOG_PAGE_SIZE = 20;

/**
 * How many of the newest matching entries can be paged through. A page is cut
 * from the merged keys of two databases, which reads every key before it.
 */
export const MAX_AUDIT_LOG_DEPTH = 10_000;

@ValidatorConstraint({ name: 'auditLogDepth' })
export class AuditLogDepth implements ValidatorConstraintInterface {
  validate(page: unknown, { object }: ValidationArguments): boolean {
    const { pageSize } = object as { pageSize?: number };
    const size = pageSize ?? DEFAULT_AUDIT_LOG_PAGE_SIZE;
    return Number(page) * Number(size) <= MAX_AUDIT_LOG_DEPTH;
  }

  defaultMessage(): string {
    return `only the newest ${MAX_AUDIT_LOG_DEPTH} entries can be paged through; narrow the filters to see older ones`;
  }
}
