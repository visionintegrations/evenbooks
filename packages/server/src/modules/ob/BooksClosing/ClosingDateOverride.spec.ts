import * as bcrypt from 'bcrypt';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import {
  CLOSING_DATE_ACK_HEADER,
  CLOSING_DATE_PASSWORD_HEADER,
  decideClosingDateOverride,
} from './ClosingDateOverride';

describe('decideClosingDateOverride (A1)', () => {
  const hash = bcrypt.hashSync('s3cret-pw', 4);
  const verify = (p: string, h: string) => bcrypt.compare(p, h);
  const pwConfig = {
    closingDate: '2026-03-31',
    mode: 'password' as const,
    passwordHash: hash,
  };
  const warnConfig = {
    closingDate: '2026-03-31',
    mode: 'warn' as const,
    passwordHash: null,
  };
  const lock = {
    lockingGroup: 'all',
    transactionDate: '2026-03-10',
    activeLockToDate: '2026-03-31',
  };
  const pwHeader = { [CLOSING_DATE_PASSWORD_HEADER]: 's3cret-pw' };
  const ack = { [CLOSING_DATE_ACK_HEADER]: 'true' };

  it('falls back to the engine without a closing date or request', async () => {
    await expect(
      decideClosingDateOverride(null, lock, {}, verify),
    ).resolves.toEqual({ outcome: 'engine' });
    await expect(
      decideClosingDateOverride(pwConfig, lock, null, verify),
    ).resolves.toEqual({ outcome: 'engine' });
    await expect(
      decideClosingDateOverride(
        { ...pwConfig, closingDate: null },
        lock,
        {},
        verify,
      ),
    ).resolves.toEqual({ outcome: 'engine' });
  });

  it('never overrides a module lock (sales/purchases/financial)', async () => {
    for (const lockingGroup of ['sales', 'purchases', 'financial']) {
      await expect(
        decideClosingDateOverride(
          warnConfig,
          { ...lock, lockingGroup },
          ack,
          verify,
        ),
      ).resolves.toEqual({ outcome: 'engine' });
      await expect(
        decideClosingDateOverride(
          pwConfig,
          { ...lock, lockingGroup },
          pwHeader,
          verify,
        ),
      ).resolves.toEqual({ outcome: 'engine' });
    }
  });

  it('never overrides an `all` lock set to another date than the closing date', async () => {
    await expect(
      decideClosingDateOverride(
        warnConfig,
        { ...lock, activeLockToDate: '2026-06-30' },
        ack,
        verify,
      ),
    ).resolves.toEqual({ outcome: 'engine' });
    await expect(
      decideClosingDateOverride(
        pwConfig,
        { ...lock, activeLockToDate: null },
        pwHeader,
        verify,
      ),
    ).resolves.toEqual({ outcome: 'engine' });
  });

  it('never overrides a transaction dated after the closing date', async () => {
    await expect(
      decideClosingDateOverride(
        warnConfig,
        { ...lock, transactionDate: '2026-04-01' },
        ack,
        verify,
      ),
    ).resolves.toEqual({ outcome: 'engine' });
    await expect(
      decideClosingDateOverride(
        warnConfig,
        { ...lock, transactionDate: null },
        ack,
        verify,
      ),
    ).resolves.toEqual({ outcome: 'engine' });
  });

  it('accepts the closing date itself (on or before)', async () => {
    await expect(
      decideClosingDateOverride(
        warnConfig,
        { ...lock, transactionDate: '2026-03-31' },
        ack,
        verify,
      ),
    ).resolves.toEqual({ outcome: 'allow', method: 'acknowledged' });
  });

  it('password mode: requires, rejects and accepts the password', async () => {
    await expect(
      decideClosingDateOverride(pwConfig, lock, {}, verify),
    ).resolves.toEqual({
      outcome: 'reject',
      error: 'CLOSING_DATE_PASSWORD_REQUIRED',
    });
    await expect(
      decideClosingDateOverride(
        pwConfig,
        lock,
        { [CLOSING_DATE_PASSWORD_HEADER]: 'wrong' },
        verify,
      ),
    ).resolves.toEqual({
      outcome: 'reject',
      error: 'CLOSING_DATE_PASSWORD_INVALID',
    });
    await expect(
      decideClosingDateOverride(pwConfig, lock, pwHeader, verify),
    ).resolves.toEqual({ outcome: 'allow', method: 'password' });
  });

  it('password mode: an acknowledgement alone is not enough', async () => {
    await expect(
      decideClosingDateOverride(pwConfig, lock, ack, verify),
    ).resolves.toMatchObject({ outcome: 'reject' });
  });

  it('warn mode: needs the acknowledgement header', async () => {
    await expect(
      decideClosingDateOverride(warnConfig, lock, {}, verify),
    ).resolves.toEqual({ outcome: 'reject', error: 'CLOSING_DATE_WARNING' });
    await expect(
      decideClosingDateOverride(warnConfig, lock, ack, verify),
    ).resolves.toEqual({ outcome: 'allow', method: 'acknowledged' });
  });
});

describe('TransactionsLockingGuard override hook (A1)', () => {
  const repo = {
    getTransactionsLocking: jest.fn().mockResolvedValue({
      isEnabled: true,
      lockToDate: '2026-03-31',
    }),
  };

  it('throws the engine lock error without a hook', async () => {
    const guard = new TransactionsLockingGuard(repo as any);
    await expect(
      guard.validateTransactionsLocking(
        '2026-03-10',
        TransactionsLockingGroup.All,
      ),
    ).rejects.toMatchObject({ errorType: 'TRANSACTIONS_DATE_LOCKED' });
  });

  it('lets the write through when the hook accepts the override', async () => {
    const hook = { tryOverride: jest.fn().mockResolvedValue(true) };
    const guard = new TransactionsLockingGuard(repo as any, hook);
    await expect(
      guard.validateTransactionsLocking(
        '2026-03-10',
        TransactionsLockingGroup.Sales,
      ),
    ).resolves.toBeUndefined();
    expect(hook.tryOverride).toHaveBeenCalledWith({
      transactionDate: '2026-03-10',
      lockingGroup: TransactionsLockingGroup.Sales,
    });
  });

  it('keeps the engine error when the hook declines, and skips the hook after the lock date', async () => {
    const hook = { tryOverride: jest.fn().mockResolvedValue(false) };
    const guard = new TransactionsLockingGuard(repo as any, hook);
    await expect(
      guard.validateTransactionsLocking(
        '2026-03-10',
        TransactionsLockingGroup.All,
      ),
    ).rejects.toMatchObject({ errorType: 'TRANSACTIONS_DATE_LOCKED' });
    hook.tryOverride.mockClear();
    await guard.validateTransactionsLocking(
      '2026-04-01',
      TransactionsLockingGroup.All,
    );
    expect(hook.tryOverride).not.toHaveBeenCalled();
  });
});
