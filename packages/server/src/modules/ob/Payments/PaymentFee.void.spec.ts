import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TransactionsLockingGroup } from '@/modules/TransactionsLocking/types/TransactionsLocking.types';
import { PaymentFeeService } from './PaymentFee.service';

/** Evenbooks M7e (B3): the fee void passes the same lock and bank guards as an A1 void. */

const chain = (result: unknown) => {
  const b: any = {};
  for (const m of [
    'findById',
    'forUpdate',
    'where',
    'patch',
    'withGraphFetched',
  ])
    b[m] = jest.fn(() => b);
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

/** A knex-like fake for the bank tables (where / whereIn / first). */
const fakeTrx = (rows: Record<string, any[]>): any => {
  const trx: any = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    const b: any = {
      where: (col: string, v: unknown) => {
        filters.push((r) => r[col] === v);
        return b;
      },
      whereIn: (col: string, vs: unknown[]) => {
        filters.push((r) => vs.includes(r[col]));
        return b;
      },
      forUpdate: () => b,
      first: async () =>
        (rows[table] || []).find((r) => filters.every((f) => f(r))),
    };
    return b;
  };
  return trx;
};

const fee = {
  id: 5,
  intentId: 7,
  feeDate: '2026-01-10',
  voidedAt: null,
  amount: '3.200',
};
const stored = [
  {
    id: 11,
    accountId: 60,
    debit: 3.2,
    credit: 0,
    date: '2026-01-10',
    referenceType: 'ObPaymentFee',
    referenceId: 5,
    account: { id: 60 },
  },
  {
    id: 12,
    accountId: 70,
    debit: 0,
    credit: 3.2,
    date: '2026-01-10',
    referenceType: 'ObPaymentFee',
    referenceId: 5,
    account: { id: 70 },
  },
];

const build = (opts: {
  rows?: Record<string, any[]>;
  lockError?: Error;
  theFee?: Record<string, unknown>;
}) => {
  const ledger = { commit: jest.fn(() => Promise.resolve()) };
  const lockingGuard = {
    transactionsLockingGuard: jest.fn(() =>
      opts.lockError ? Promise.reject(opts.lockError) : Promise.resolve(),
    ),
  };
  const links = {
    lockDrafts: jest.fn(() => Promise.resolve()),
    untick: jest.fn(() => Promise.resolve()),
  };
  const glQuery = chain(stored);
  const trx = fakeTrx(opts.rows ?? {});
  const s = new PaymentFeeService(
    {} as any,
    {} as any,
    {} as any,
    ledger as any,
    lockingGuard as any,
    { withTransaction: (work: any) => work(trx) } as any,
    { get: () => 11 } as any,
    (() => ({ query: () => chain({}) })) as any,
    (() => ({ query: () => chain({ ...fee, ...(opts.theFee ?? {}) }) })) as any,
    (() => ({ query: () => chain(null) })) as any,
    (() => ({ query: () => glQuery })) as any,
    links as any,
  );
  return { s, links, ledger, lockingGuard, glQuery };
};

describe('PaymentFeeService.voidFee (M7e guards)', () => {
  it('reverses a fee in an open, unreconciled period, checking the Sales lock on the fee date', async () => {
    const { s, ledger, lockingGuard, glQuery } = build({});
    await s.voidFee(5, 'wrong fee');
    expect(lockingGuard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-01-10',
      TransactionsLockingGroup.Sales,
    );
    expect(glQuery.forUpdate).toHaveBeenCalled();
    const entries = (ledger.commit.mock.calls[0] as any)[0].entries;
    expect(entries).toEqual([
      expect.objectContaining({ accountId: 60, debit: 0, credit: 3.2 }),
      expect.objectContaining({ accountId: 70, debit: 3.2, credit: 0 }),
    ]);
  });

  it('maps a closed period or transactions lock to PAYMENT_FEE_PERIOD_CLOSED (409) and posts nothing', async () => {
    const { s, ledger } = build({
      lockError: new ServiceError('TRANSACTIONS_DATE_LOCKED', 'locked'),
    });
    await expect(s.voidFee(5)).rejects.toMatchObject({
      errorType: 'PAYMENT_FEE_PERIOD_CLOSED',
      httpStatus: HttpStatus.CONFLICT,
    });
    expect(ledger.commit).not.toHaveBeenCalled();
  });

  it('rethrows an unexpected error from the lock check unchanged', async () => {
    const { s } = build({ lockError: new Error('db down') });
    await expect(s.voidFee(5)).rejects.toThrow('db down');
  });

  it('refuses a fee whose clearing row is reconciled (PAYMENT_FEE_RECONCILED, 409) and posts nothing', async () => {
    const { s, ledger } = build({
      rows: {
        bankReconciliationTransactions: [
          { accountTransactionId: 12, reconciliationId: 4 },
        ],
      },
    });
    await expect(s.voidFee(5)).rejects.toMatchObject({
      errorType: 'PAYMENT_FEE_RECONCILED',
      httpStatus: HttpStatus.CONFLICT,
      payload: { reconciliationId: 4 },
    });
    expect(ledger.commit).not.toHaveBeenCalled();
  });

  it('refuses a fee matched to a bank transaction (PAYMENT_FEE_MATCHED, 409)', async () => {
    const { s, ledger } = build({
      rows: {
        matchedBankTransactions: [
          { id: 1, referenceType: 'ObPaymentFee', referenceId: 5 },
        ],
      },
    });
    await expect(s.voidFee(5)).rejects.toMatchObject({
      errorType: 'PAYMENT_FEE_MATCHED',
      httpStatus: HttpStatus.CONFLICT,
    });
    expect(ledger.commit).not.toHaveBeenCalled();
  });

  it('locks the reconciliations in progress before the ledger rows', async () => {
    const { s, links, glQuery } = build({});
    await s.voidFee(5);
    expect(links.lockDrafts).toHaveBeenCalledWith(
      ['ObPaymentFee'],
      5,
      expect.anything(),
    );
    expect(links.lockDrafts.mock.invocationCallOrder[0]).toBeLessThan(
      glQuery.forUpdate.mock.invocationCallOrder[0],
    );
  });

  it('removes the ticks of the fee from a reconciliation in progress before reversing', async () => {
    const { s, links, ledger } = build({});
    await s.voidFee(5);
    expect(links.untick).toHaveBeenCalledWith(
      ['ObPaymentFee'],
      5,
      stored,
      expect.anything(),
    );
    expect(links.untick.mock.invocationCallOrder[0]).toBeLessThan(
      ledger.commit.mock.invocationCallOrder[0],
    );
  });

  it('still refuses an already voided fee first', async () => {
    const { s, lockingGuard } = build({
      theFee: { voidedAt: '2026-02-01 10:00:00' },
    });
    await expect(s.voidFee(5)).rejects.toMatchObject({
      errorType: 'PAYMENT_FEE_ALREADY_VOIDED',
    });
    expect(lockingGuard.transactionsLockingGuard).not.toHaveBeenCalled();
  });
});
