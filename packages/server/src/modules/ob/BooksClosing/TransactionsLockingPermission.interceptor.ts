/**
 * Evenbooks (A1): the engine's /transactions-locking write routes have no permission
 * guard, so any user could move or cancel the lock behind the closing date. This global
 * interceptor requires Preferences/manage-closing-date on them and writes each change (and each
 * denial) to the audit log. No upstream file is edited.
 */
import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { from, Observable } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';

const ROUTES: Record<string, string> = {
  lock: 'lock',
  'cancel-lock': 'cancel_lock',
  'unlock-partial': 'unlock_partial',
  'cancel-unlock-partial': 'cancel_unlock_partial',
};

export const LOCKING_AUDIT_SUBJECT = 'TransactionsLocking';

/** Returns the audit action suffix for a lock-changing route, else null. */
export function matchLockingRoute(
  method: string,
  routePath: string,
): string | null {
  if (method.toUpperCase() !== 'PUT') return null;
  const m = /^\/?(?:api\/)?transactions-locking\/([a-z-]+)$/.exec(routePath);
  return (m && ROUTES[m[1]]) || null;
}

@Injectable()
export class TransactionsLockingPermissionInterceptor
  implements NestInterceptor
{
  constructor(
    private readonly authorizationGuard: AuthorizationGuard,
    private readonly auditLog: AuditLogService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<any>> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const action = req?.route?.path
      ? matchLockingRoute(req.method, req.route.path)
      : null;
    if (!action) return next.handle();

    const body = req.body ?? {};
    const metadata = {
      route: action,
      module: body.module ?? null,
      lockToDate: body.lockToDate ?? body.lock_to_date ?? null,
      unlockFromDate: body.unlockFromDate ?? body.unlock_from_date ?? null,
      unlockToDate: body.unlockToDate ?? body.unlock_to_date ?? null,
      reason: body.reason ?? null,
    };
    let ability = req.ability;
    try {
      ability = ability ?? (await this.authorizationGuard.getAbilityForUser());
    } catch {
      ability = null;
    }
    if (!ability?.can('manage-closing-date', 'Preferences')) {
      await this.auditLog
        .record({
          action: 'transactions_locking_denied',
          subject: LOCKING_AUDIT_SUBJECT,
          metadata,
        })
        .catch(() => undefined);
      throw new ForbiddenException(
        'You do not have permission to change transactions locking.',
      );
    }
    return next.handle().pipe(
      mergeMap((res) =>
        from(
          this.auditLog
            .record({
              action: `transactions_locking_${action}`,
              subject: LOCKING_AUDIT_SUBJECT,
              metadata,
            })
            .then(() => res),
        ),
      ),
    );
  }
}
