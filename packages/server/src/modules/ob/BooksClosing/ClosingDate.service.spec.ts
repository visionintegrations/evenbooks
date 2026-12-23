import * as bcrypt from 'bcrypt';
import { CLS_REQ } from 'nestjs-cls';
import { ClosingDateService } from './ClosingDate.service';

/** tryOverride with fakes: config row, active lock, request, ability, audit log. */
function build(opts: {
  mode?: 'warn' | 'password';
  headers?: Record<string, string>;
  canMutatePreferences?: boolean;
  lockToDate?: string;
  abilityOnRequest?: boolean;
  lockedOut?: boolean;
}) {
  const passwordHash = bcrypt.hashSync('s3cret-pw', 4);
  const row = {
    closingDate: '2026-03-31',
    mode: opts.mode ?? 'warn',
    passwordHash,
  };
  const ability = {
    can: jest.fn(
      (action: string, subject: string) =>
        !!opts.canMutatePreferences &&
        action === 'manage-closing-date' &&
        subject === 'Preferences',
    ),
  };
  const req: any = {
    method: 'POST',
    originalUrl: '/api/expenses',
    headers: opts.headers ?? {},
    ...(opts.abilityOnRequest === false ? {} : { ability }),
  };
  const store = new Map<any, any>([[CLS_REQ, req]]);
  const cls: any = {
    get: (k: any) => store.get(k),
    set: (k: any, v: any) => store.set(k, v),
  };
  const knex: any = () => ({ first: async () => row });
  const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
  const lockingRepo = {
    getTransactionsLocking: jest.fn().mockResolvedValue({
      isEnabled: true,
      lockToDate: opts.lockToDate ?? '2026-03-31',
    }),
  };
  const authorizationGuard = {
    getAbilityForUser: jest.fn().mockResolvedValue(ability),
  };
  const limiter = {
    isLocked: jest.fn().mockResolvedValue(!!opts.lockedOut),
    recordFailure: jest.fn().mockResolvedValue(undefined),
    reset: jest.fn().mockResolvedValue(undefined),
  };
  store.set('organizationId', 'org1');
  store.set('userId', 7);
  const service = new ClosingDateService(
    cls,
    () => knex,
    auditLog as any,
    (async () => ({})) as any,
    lockingRepo as any,
    authorizationGuard as any,
    limiter as any,
  );
  return { service, auditLog, authorizationGuard, limiter };
}

const actions = (auditLog: { record: jest.Mock }) =>
  auditLog.record.mock.calls.map((c) => c[0].action);

describe('ClosingDateService.tryOverride (A1)', () => {
  const args = { transactionDate: '2026-03-10', lockingGroup: 'all' };

  it('allows and audits an override by a user with Preferences/manage-closing-date', async () => {
    const { service, auditLog } = build({
      headers: { 'x-closing-date-acknowledge': 'true' },
      canMutatePreferences: true,
    });
    await expect(service.tryOverride(args)).resolves.toBe(true);
    expect(actions(auditLog)).toEqual(['closing_date_override']);
  });

  it('refuses (403) and audits an override without Preferences/manage-closing-date', async () => {
    const { service, auditLog } = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 's3cret-pw' },
      canMutatePreferences: false,
    });
    await expect(service.tryOverride(args)).rejects.toMatchObject({
      errorType: 'CLOSING_DATE_OVERRIDE_FORBIDDEN',
    });
    expect(actions(auditLog)).toEqual(['closing_date_override_denied']);
  });

  it('resolves the ability when the route has no AuthorizationGuard', async () => {
    const { service, authorizationGuard } = build({
      headers: { 'x-closing-date-acknowledge': 'true' },
      canMutatePreferences: true,
      abilityOnRequest: false,
    });
    await expect(service.tryOverride(args)).resolves.toBe(true);
    expect(authorizationGuard.getAbilityForUser).toHaveBeenCalled();
  });

  it('leaves module locks and other lock dates to the engine', async () => {
    const a = build({
      headers: { 'x-closing-date-acknowledge': 'true' },
      canMutatePreferences: true,
    });
    await expect(
      a.service.tryOverride({ ...args, lockingGroup: 'sales' }),
    ).resolves.toBe(false);
    const b = build({
      headers: { 'x-closing-date-acknowledge': 'true' },
      canMutatePreferences: true,
      lockToDate: '2026-06-30',
    });
    await expect(b.service.tryOverride(args)).resolves.toBe(false);
    expect(a.auditLog.record).not.toHaveBeenCalled();
    expect(b.auditLog.record).not.toHaveBeenCalled();
  });

  it('audits a wrong password', async () => {
    const { service, auditLog } = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 'nope-nope' },
      canMutatePreferences: true,
    });
    await expect(service.tryOverride(args)).rejects.toMatchObject({
      errorType: 'CLOSING_DATE_PASSWORD_INVALID',
    });
    expect(actions(auditLog)).toEqual(['closing_date_override_failed']);
  });
});

describe('ClosingDateService.tryOverride password hardening (A1)', () => {
  const args = { transactionDate: '2026-03-10', lockingGroup: 'all' };

  it('gives a user without permission the same error for a right and a wrong password, without checking it', async () => {
    const compare = jest.spyOn(bcrypt, 'compare');
    compare.mockClear();
    const errs = [];
    for (const pw of ['s3cret-pw', 'nope-nope']) {
      const { service, limiter } = build({
        mode: 'password',
        headers: { 'x-closing-date-password': pw },
        canMutatePreferences: false,
      });
      const e: any = await service.tryOverride(args).catch((x) => x);
      errs.push([e.errorType, e.message, e.status ?? e.httpStatus]);
      expect(limiter.recordFailure).not.toHaveBeenCalled();
    }
    expect(errs[0]).toEqual(errs[1]);
    expect(errs[0][0]).toBe('CLOSING_DATE_OVERRIDE_FORBIDDEN');
    expect(compare).not.toHaveBeenCalled();
    compare.mockRestore();
  });

  it('records a failed attempt for the tenant and user', async () => {
    const { service, limiter } = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 'nope-nope' },
      canMutatePreferences: true,
    });
    await expect(service.tryOverride(args)).rejects.toMatchObject({
      errorType: 'CLOSING_DATE_PASSWORD_INVALID',
    });
    expect(limiter.recordFailure).toHaveBeenCalledWith('org1:7');
  });

  it('counts one wrong password once per request, but refuses every check', async () => {
    const { service, limiter } = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 'nope-nope' },
      canMutatePreferences: true,
    });
    for (const transactionDate of ['2026-03-01', '2026-02-01']) {
      await expect(
        service.tryOverride({ ...args, transactionDate }),
      ).rejects.toMatchObject({ errorType: 'CLOSING_DATE_PASSWORD_INVALID' });
    }
    expect(limiter.recordFailure).toHaveBeenCalledTimes(1);
    // A separate request (fresh context) counts again.
    const next = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 'nope-nope' },
      canMutatePreferences: true,
    });
    await expect(next.service.tryOverride(args)).rejects.toBeDefined();
    expect(next.limiter.recordFailure).toHaveBeenCalledTimes(1);
  });

  it('runs bcrypt once for several checks in a request, refuses all, counts one failure', async () => {
    const compare = jest.spyOn(bcrypt, 'compare');
    compare.mockClear();
    const { service, limiter } = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 'nope-nope' },
      canMutatePreferences: true,
    });
    for (const transactionDate of ['2026-03-01', '2026-02-01', '2026-01-01']) {
      await expect(
        service.tryOverride({ ...args, transactionDate }),
      ).rejects.toMatchObject({ errorType: 'CLOSING_DATE_PASSWORD_INVALID' });
    }
    expect(compare).toHaveBeenCalledTimes(1);
    expect(limiter.recordFailure).toHaveBeenCalledTimes(1);
    // A new request checks again.
    const next = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 'nope-nope' },
      canMutatePreferences: true,
    });
    await expect(next.service.tryOverride(args)).rejects.toBeDefined();
    expect(compare).toHaveBeenCalledTimes(2);
    compare.mockRestore();
  });

  it('refuses (429) and audits while locked out, even with the right password', async () => {
    const compare = jest.spyOn(bcrypt, 'compare');
    compare.mockClear();
    const { service, auditLog } = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 's3cret-pw' },
      canMutatePreferences: true,
      lockedOut: true,
    });
    await expect(service.tryOverride(args)).rejects.toMatchObject({
      errorType: 'CLOSING_DATE_PASSWORD_LOCKED',
    });
    expect(compare).not.toHaveBeenCalled();
    expect(actions(auditLog)).toEqual(['closing_date_override_locked']);
    compare.mockRestore();
  });

  it('clears failures after a correct password', async () => {
    const { service, limiter } = build({
      mode: 'password',
      headers: { 'x-closing-date-password': 's3cret-pw' },
      canMutatePreferences: true,
    });
    await expect(service.tryOverride(args)).resolves.toBe(true);
    expect(limiter.reset).toHaveBeenCalledWith('org1:7');
  });
});

describe('ClosingDateService.setClosingDate (A1)', () => {
  function build(saveFails: boolean) {
    const writes: string[] = [];
    let committed = false;
    const trx: any = (table: string) => ({
      first: async () => undefined,
      insert: async () => writes.push(`insert:${table}`),
      where: () => ({ update: async () => writes.push(`update:${table}`) }),
      update: async () => writes.push(`update:${table}`),
    });
    const knex: any = (table: string) => ({
      first: async () => undefined,
      ...trx(table),
    });
    knex.transaction = async (fn: any) => {
      await fn(trx); // throws -> rolled back, never committed
      committed = true;
    };
    const set = jest.fn();
    const save = jest.fn(async (t: any) => {
      expect(t).toBe(trx);
      if (saveFails) throw new Error('settings write failed');
    });
    const settingsStore = jest.fn(async (t: any) => {
      expect(t).toBe(trx);
      return { set, save };
    });
    const auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    const lockingRepo = {
      getTransactionsLocking: jest.fn().mockResolvedValue({ isEnabled: true }),
    };
    const cls: any = { get: () => 1, set: () => undefined };
    const service = new ClosingDateService(
      cls,
      () => knex,
      auditLog as any,
      settingsStore as any,
      lockingRepo as any,
      {} as any,
      {} as any,
    );
    return {
      service,
      set,
      save,
      auditLog,
      writes,
      isCommitted: () => committed,
    };
  }

  it('writes the Evenbooks row and the engine lock in one transaction', async () => {
    const t = build(false);
    await t.service.setClosingDate({ closingDate: '2026-03-31', mode: 'warn' });
    expect(t.isCommitted()).toBe(true);
    expect(t.writes).toEqual(['insert:obClosingDate']);
    expect(t.set).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'all.lock_to_date', value: '2026-03-31' }),
    );
    expect(t.set).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'locking-type', value: 'all' }),
    );
    expect(t.auditLog.record).toHaveBeenCalled();
  });

  it('rolls back (no commit, no audit) when the engine lock write fails', async () => {
    const t = build(true);
    await expect(
      t.service.setClosingDate({ closingDate: '2026-03-31', mode: 'warn' }),
    ).rejects.toThrow('settings write failed');
    expect(t.isCommitted()).toBe(false);
    expect(t.auditLog.record).not.toHaveBeenCalled();
  });
});
