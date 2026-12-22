import { CreditCardCreditsService } from './CreditCardCredits.service';
import { CreditCardCreditError } from './CreditCardCredits.utils';
import { reverseStoredRows } from '@/modules/ob/BankDeposits/BankDeposits.utils';

/**
 * M8 P2: voiding a card credit commits the reversal of its STORED ledger rows (payee kept),
 * keeps the document, and refuses when the rows are missing, unbalanced or already voided.
 */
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
    'first',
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
  contactId: 4,
  date: '2026-12-10',
  currencyCode: 'USD',
  exchangeRate: 1,
  referenceType: 'CreditCardCredit',
  referenceId: 9,
  transactionType: null,
  transactionNumber: 'CC-1',
  referenceNumber: 'CC-1',
  note: null,
  indexGroup: null,
  branchId: null,
  projectId: null,
  userId: 2,
  taxRateId: null,
  taxRate: null,
  basis: null,
  account: { accountNormal: 'debit' },
});

const STORED = [
  storedRow({ id: 21, accountId: 30, debit: 80, credit: 0, index: 1 }),
  storedRow({ id: 22, accountId: 40, debit: 0, credit: 50, index: 2 }),
  storedRow({ id: 23, accountId: 41, debit: 0, credit: 30, index: 3 }),
];

const CREDIT = { id: 9, creditDate: '2026-12-10', voidedAt: null };

function setup(
  storedRows: any[],
  credit: any = CREDIT,
  reconciled: any = null,
  drafts: any[] = [],
) {
  const draftPatches: any[] = [];
  const committed: any[] = [];
  const creditPatches: any[] = [];
  const svc = new CreditCardCreditsService(
    { withTransaction: (fn: any) => fn({}) } as any,
    { get: () => 2 } as any,
    {} as any,
    { commit: async (ledger: any) => committed.push(ledger) } as any,
    { transactionsLockingGuard: async () => undefined } as any,
    (() => ({ query: () => query(credit, creditPatches) })) as any,
    (() => ({ query: () => query([], []) })) as any,
    (() => ({ query: () => query([], []) })) as any,
    (() => ({ query: () => query([], []) })) as any,
    (() => ({ query: () => query(storedRows, []) })) as any,
    (() => ({ query: () => query(reconciled, []) })) as any,
    (() => ({ query: () => query(drafts, draftPatches) })) as any,
  );
  const voidIt = () => (svc as any).voidInTransaction(9, 'test', {});
  return { voidIt, committed, creditPatches, draftPatches };
}

const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('M8 P2 card credit void', () => {
  it('commits exactly reverseStoredRows(stored) and keeps the payee', async () => {
    const t = setup(STORED);
    await t.voidIt();
    expect(t.committed).toHaveLength(1);
    const entries = t.committed[0].getEntries();
    expect(entries).toEqual(reverseStoredRows(STORED as any));
    expect(entries.map((e: any) => [e.accountId, e.debit, e.credit])).toEqual([
      [30, 0, 80],
      [40, 50, 0],
      [41, 30, 0],
    ]);
    expect(entries.every((e: any) => e.contactId === 4)).toBe(true);
    expect(t.creditPatches).toHaveLength(1);
    expect(t.creditPatches[0].voidedAt).toBeTruthy();
    expect(t.creditPatches[0].voidReason).toBe('test');
  });

  it('refuses when no stored rows exist', async () => {
    const t = setup([]);
    expect(await errOf(t.voidIt())).toBe(
      CreditCardCreditError.CARD_CREDIT_LEDGER_ROWS_MISSING,
    );
    expect(t.committed).toHaveLength(0);
    expect(t.creditPatches).toHaveLength(0);
  });

  it('refuses when the stored rows do not balance', async () => {
    const t = setup(STORED.slice(0, 2));
    expect(await errOf(t.voidIt())).toBe(
      CreditCardCreditError.CARD_CREDIT_LEDGER_UNBALANCED,
    );
    expect(t.committed).toHaveLength(0);
    expect(t.creditPatches).toHaveLength(0);
  });

  it('refuses while the credit belongs to a finished reconciliation', async () => {
    const t = setup(STORED, CREDIT, { reconciliationId: 7 });
    await expect(t.voidIt()).rejects.toMatchObject({
      errorType: 'CARD_CREDIT_RECONCILED',
      payload: { reconciliationId: 7 },
    });
    expect(t.committed).toHaveLength(0);
    expect(t.creditPatches).toHaveLength(0);
  });

  it('removes its tick from a reconciliation in progress', async () => {
    const other = { referenceType: 'Expense', referenceId: 3, index: 1 };
    const t = setup(STORED, CREDIT, null, [
      {
        id: 5,
        accountId: 30,
        account: { accountType: 'credit-card' },
        clearedBalance: 20,
        endingBalance: 100,
        difference: 80,
        draftTransactions: [
          other,
          { referenceType: 'CreditCardCredit', referenceId: 9, index: 1 },
        ],
      },
    ]);
    await t.voidIt();
    // The credit had lowered the amount owed by 80.
    expect(t.draftPatches).toEqual([
      { draftTransactions: [other], clearedBalance: 100, difference: 0 },
    ]);
    expect(t.committed).toHaveLength(1);
  });

  it('refuses a second void', async () => {
    const t = setup(STORED, { ...CREDIT, voidedAt: '2026-12-11 10:00:00' });
    expect(await errOf(t.voidIt())).toBe(
      CreditCardCreditError.CARD_CREDIT_ALREADY_VOIDED,
    );
    expect(t.committed).toHaveLength(0);
  });

  it('refuses an unknown credit', async () => {
    const t = setup(STORED, null);
    expect(await errOf(t.voidIt())).toBe(
      CreditCardCreditError.CARD_CREDIT_NOT_FOUND,
    );
  });
});
