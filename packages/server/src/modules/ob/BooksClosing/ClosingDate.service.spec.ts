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
        action === 'Mutate' &&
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
  const service = new ClosingDateService(
    cls,
    () => knex,
    auditLog as any,
    (async () => ({})) as any,
    lockingRepo as any,
    authorizationGuard as any,
  );
  return { service, auditLog, authorizationGuard };
}

const actions = (auditLog: { record: jest.Mock }) =>
  auditLog.record.mock.calls.map((c) => c[0].action);

describe('ClosingDateService.tryOverride (A1)', () => {
  const args = { transactionDate: '2026-03-10', lockingGroup: 'all' };

  it('allows and audits an override by a user with Preferences/Mutate', async () => {
    const { service, auditLog } = build({
      headers: { 'x-closing-date-acknowledge': 'true' },
      canMutatePreferences: true,
    });
    await expect(service.tryOverride(args)).resolves.toBe(true);
    expect(actions(auditLog)).toEqual(['closing_date_override']);
  });

  it('refuses (403) and audits an override without Preferences/Mutate', async () => {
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
