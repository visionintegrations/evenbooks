import { BankDepositsService } from './BankDeposits.service';
import { BankDepositError, reverseStoredRows } from './BankDeposits.utils';

/**
 * Evenbooks C3 review: voiding a deposit commits the reversal of its STORED ledger rows,
 * never a rebuild from the lines, and refuses to void when those rows are missing.
 */

/** A chainable, thenable query that resolves to `result`; records patch() calls. */
const query = (result: any, patches: any[]) => {
  const q: any = {};
  for (const m of [
    'findById',
    'whereNull',
    'forUpdate',
    'withGraphFetched',
    'modifiers',
    'where',
    'whereIn',
    'select',
  ]) {
    q[m] = () => q;
  }
  q.patch = (p: any) => {
    patches.push(p);
    return Promise.resolve(1);
  };
  q.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej);
  return q;
};

const storedRow = (r: {
  id: number;
  accountId: number;
  debit: number;
  credit: number;
  index: number;
}) => ({
  ...r,
  contactId: null,
  date: '2026-12-01',
  currencyCode: 'USD',
  exchangeRate: 1,
  referenceType: 'BankDeposit',
  referenceId: 5,
  transactionType: null,
  transactionNumber: 'D-1',
  referenceNumber: 'D-1',
  note: null,
  indexGroup: null,
  branchId: null,
  projectId: null,
  userId: 3,
  taxRateId: null,
  taxRate: null,
  basis: null,
  account: { accountNormal: 'debit' },
});

// A deposit posted before line contacts existed: contact-less Undeposited Funds rows,
// although its lines name customers 1 and 2.
const STORED = [
  storedRow({ id: 11, accountId: 10, debit: 33, credit: 0, index: 1 }),
  storedRow({ id: 12, accountId: 20, debit: 0, credit: 11, index: 3 }),
  storedRow({ id: 13, accountId: 20, debit: 0, credit: 22, index: 4 }),
];

const DEPOSIT = {
  id: 5,
  depositDate: '2026-12-01',
  voidedAt: null,
  depositToAccountId: 10,
  lines: [
    { accountId: 20, amount: 11, receivedFromId: 1, index: 0 },
    { accountId: 20, amount: 22, receivedFromId: 2, index: 1 },
  ],
};

function setup(
  storedRows: any[],
  reconciliationId: number | null = null,
  matched: any = undefined,
) {
  const trx: any = (table: string) => {
    const q: any = {};
    for (const m of ['where', 'whereIn', 'forUpdate']) q[m] = () => q;
    q.first = async () =>
      table === 'matchedBankTransactions' ? matched : undefined;
    return q;
  };
  const calls: any[] = [];
  const committed: any[] = [];
  const depositPatches: any[] = [];
  const linePatches: any[] = [];
  const svc = new BankDepositsService(
    { withTransaction: (fn: any) => fn(trx) } as any,
    { get: () => 3 } as any,
    {} as any,
    {
      commit: async (ledger: any) => {
        calls.push('commit');
        committed.push(ledger);
      },
    } as any,
    { transactionsLockingGuard: async () => undefined } as any,
    {} as any,
    {} as any, // M8-FX rate resolver (not used by void)
    (() => ({ query: () => query(DEPOSIT, depositPatches) })) as any,
    (() => ({ query: () => query([], linePatches) })) as any,
    (() => ({ query: () => query([], []) })) as any,
    (() => ({ query: () => query([], []) })) as any,
    (() => ({ query: () => query([], []) })) as any,
    (() => ({ query: () => query([], []) })) as any,
    (() => ({ query: () => query(storedRows, []) })) as any,
    {
      findReconciliationId: async () => reconciliationId,
      untick: async (types: string[], id: number, rows: any[]) =>
        calls.push(['untick', types, id, rows.length]),
    } as any,
  );
  const voidIt = () => (svc as any).voidInTransaction(5, 'test', trx);
  const deleteIt = () => svc.deleteDeposit(5);
  return { voidIt, deleteIt, calls, committed, depositPatches, linePatches };
}

describe('A5 voidInTransaction (C3 review)', () => {
  it('commits exactly reverseStoredRows(storedRows) for contact-less rows', async () => {
    const t = setup(STORED);
    await t.voidIt();
    expect(t.committed).toHaveLength(1);
    expect(t.committed[0].getEntries()).toEqual(
      reverseStoredRows(STORED as any),
    );
    // No contact appears from the lines: the stored rows had none.
    expect(
      t.committed[0].getEntries().map((e: any) => e.contactId ?? null),
    ).toEqual([null, null, null]);
    expect(t.depositPatches).toHaveLength(1);
    expect(t.depositPatches[0].voidedAt).toBeTruthy();
  });

  it('refuses to void when the deposit has no stored ledger rows', async () => {
    const t = setup([]);
    let err: any;
    try {
      await t.voidIt();
    } catch (e) {
      err = e;
    }
    expect(err?.errorType).toBe(BankDepositError.DEPOSIT_LEDGER_ROWS_MISSING);
    expect(t.committed).toHaveLength(0);
    expect(t.linePatches).toHaveLength(0);
    expect(t.depositPatches).toHaveLength(0);
  });

  it('refuses to void when the stored rows do not balance', async () => {
    const t = setup(STORED.slice(0, 2));
    let err: any;
    try {
      await t.voidIt();
    } catch (e) {
      err = e;
    }
    expect(err?.errorType).toBe(BankDepositError.DEPOSIT_LEDGER_UNBALANCED);
    expect(t.committed).toHaveLength(0);
    expect(t.linePatches).toHaveLength(0);
    expect(t.depositPatches).toHaveLength(0);
  });

  it('refuses to void or delete a deposit in a finished reconciliation', async () => {
    for (const run of ['voidIt', 'deleteIt'] as const) {
      const t = setup(STORED, 7);
      await expect(t[run]()).rejects.toMatchObject({
        errorType: 'BANK_DEPOSIT_RECONCILED',
        payload: { reconciliationId: 7 },
      });
      expect(t.calls).toEqual([]);
      expect(t.linePatches).toHaveLength(0);
      expect(t.depositPatches).toHaveLength(0);
    }
  });

  it('refuses to void or delete a deposit matched to a bank transaction', async () => {
    for (const run of ['voidIt', 'deleteIt'] as const) {
      const t = setup(STORED, null, { id: 1 });
      await expect(t[run]()).rejects.toMatchObject({
        errorType: 'BANK_DEPOSIT_MATCHED',
      });
      expect(t.calls).toEqual([]);
      expect(t.depositPatches).toHaveLength(0);
    }
  });

  it('removes its ticks from a reconciliation in progress before reversing', async () => {
    const t = setup(STORED);
    await t.voidIt();
    expect(t.calls).toEqual([['untick', ['BankDeposit'], 5, 3], 'commit']);
  });
});
