import { ForbiddenException } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import {
  matchLockingRoute,
  TransactionsLockingPermissionInterceptor,
} from './TransactionsLockingPermission.interceptor';

const ctx = (req: any): any => ({
  getType: () => 'http',
  switchToHttp: () => ({ getRequest: () => req }),
});

function build(canMutate: boolean, onRequest = true) {
  const ability = {
    can: (a: string, s: string) =>
      canMutate && a === 'manage-closing-date' && s === 'Preferences',
  };
  const auth = { getAbilityForUser: jest.fn().mockResolvedValue(ability) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const interceptor = new TransactionsLockingPermissionInterceptor(
    auth as any,
    audit as any,
  );
  const req = (path: string, body: any = {}) => ({
    method: 'PUT',
    route: { path },
    body,
    ...(onRequest ? { ability } : {}),
  });
  return { interceptor, auth, audit, req };
}

describe('matchLockingRoute (A1)', () => {
  it('matches only the engine lock-changing routes', () => {
    expect(matchLockingRoute('PUT', '/api/transactions-locking/lock')).toBe(
      'lock',
    );
    expect(
      matchLockingRoute('PUT', '/api/transactions-locking/cancel-lock'),
    ).toBe('cancel_lock');
    expect(
      matchLockingRoute('PUT', '/api/transactions-locking/unlock-partial'),
    ).toBe('unlock_partial');
    expect(
      matchLockingRoute(
        'PUT',
        '/api/transactions-locking/cancel-unlock-partial',
      ),
    ).toBe('cancel_unlock_partial');
    expect(matchLockingRoute('GET', '/api/transactions-locking')).toBeNull();
    expect(matchLockingRoute('PUT', '/api/closing-date')).toBeNull();
  });
});

describe('TransactionsLockingPermissionInterceptor (A1)', () => {
  it('refuses (403) and audits a lock change without Preferences/manage-closing-date', async () => {
    const { interceptor, audit, req } = build(false);
    const handler = { handle: jest.fn(() => of({})) };
    await expect(
      interceptor.intercept(
        ctx(req('/api/transactions-locking/cancel-lock')),
        handler,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(handler.handle).not.toHaveBeenCalled();
    expect(audit.record.mock.calls[0][0]).toMatchObject({
      action: 'transactions_locking_denied',
      subject: 'TransactionsLocking',
    });
  });

  it('allows and audits a lock change by an admin', async () => {
    const { interceptor, audit, req } = build(true);
    const handler = { handle: jest.fn(() => of({ data: { ok: 1 } })) };
    const out = await interceptor.intercept(
      ctx(
        req('/api/transactions-locking/unlock-partial', {
          module: 'all',
          reason: 'fix',
        }),
      ),
      handler,
    );
    await expect(lastValueFrom(out)).resolves.toEqual({ data: { ok: 1 } });
    expect(audit.record.mock.calls[0][0]).toMatchObject({
      action: 'transactions_locking_unlock_partial',
      metadata: expect.objectContaining({ module: 'all', reason: 'fix' }),
    });
  });

  it('resolves the ability when the engine controller has no AuthorizationGuard', async () => {
    const { interceptor, auth, req } = build(true, false);
    const handler = { handle: jest.fn(() => of({})) };
    await lastValueFrom(
      await interceptor.intercept(
        ctx(req('/api/transactions-locking/lock')),
        handler,
      ),
    );
    expect(auth.getAbilityForUser).toHaveBeenCalled();
  });

  it('ignores other routes', async () => {
    const { interceptor, audit } = build(false);
    const handler = { handle: jest.fn(() => of({})) };
    await interceptor.intercept(
      ctx({ method: 'GET', route: { path: '/api/sale-invoices' } }),
      handler,
    );
    expect(handler.handle).toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
