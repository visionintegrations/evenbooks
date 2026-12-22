import { primaryDimensionsFor } from '../PrimaryDimensions/PrimaryDimensions.testing';
import { BankFeedPostingService } from './BankFeedPosting.service';

/**
 * A1 closing date: every C1 ledger write (add, split, transfer, reconcile adjustment, rule auto-add, all
 * through post()) and every undo (voidInTransaction) goes through the engine TransactionsLockingGuard,
 * which consults the A1 closing-date override. A refused guard must stop the write before anything lands.
 */
const locked = Object.assign(new Error('Transactions locked'), {
  errorType: 'CLOSING_DATE_PASSWORD_REQUIRED',
});

/** A thenable query stub: every builder call returns itself, awaiting it resolves `result`. */
const q = (result: unknown, calls: string[]) => {
  const b: any = {};
  for (const m of [
    'findById',
    'forUpdate',
    'withGraphFetched',
    'where',
    'whereIn',
    'orderBy',
    'insertGraphAndFetch',
  ])
    b[m] = jest.fn(() => {
      calls.push(m);
      return b;
    });
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const build = (posting: unknown) => {
  const postingCalls: string[] = [];
  const reconciledCalls: string[] = [];
  const guard = {
    transactionsLockingGuard: jest.fn(() => Promise.reject(locked)),
  };
  const ledgerStorage = { commit: jest.fn(() => Promise.resolve()) };
  const common = { baseCurrency: jest.fn(() => Promise.resolve('USD')) };
  const s = new BankFeedPostingService(
    {} as any,
    {} as any,
    {} as any,
    ledgerStorage as any,
    guard as any,
    common as any,
    {} as any,
    {} as any,
    (() => ({ query: () => q(posting, postingCalls) })) as any,
    (() => ({})) as any,
    (() => ({})) as any,
    (() => ({})) as any,
    (() => ({ query: () => q(null, reconciledCalls) })) as any,
    {} as any,
    (() => ({ query: () => q([], []) })) as any,
    (() => ({ query: () => q([], []) })) as any,
    primaryDimensionsFor().service,
  );
  return { s, guard, ledgerStorage, common, postingCalls };
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('BankFeedPostingService closing date', () => {
  it('post() checks the financial lock on the posting date and writes nothing when refused', async () => {
    const { s, guard, ledgerStorage, common, postingCalls } = build(null);
    const spec = { date: '2026-01-31', amountMilli: 1000 } as any;
    expect(await codeOf(s.post(spec, {} as any))).toBe(
      'CLOSING_DATE_PASSWORD_REQUIRED',
    );
    expect(guard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-01-31',
      'financial',
    );
    expect(common.baseCurrency).not.toHaveBeenCalled();
    expect(postingCalls).not.toContain('insertGraphAndFetch');
    expect(ledgerStorage.commit).not.toHaveBeenCalled();
  });

  it('undo checks the lock on the original posting date and writes no reversal when refused', async () => {
    const posting = {
      id: 7,
      date: new Date('2026-01-31T00:00:00'),
      voidedAt: null,
      lines: [],
    };
    const { s, guard, ledgerStorage } = build(posting);
    expect(await codeOf(s.voidInTransaction(7, 'undo', {} as any))).toBe(
      'CLOSING_DATE_PASSWORD_REQUIRED',
    );
    expect(guard.transactionsLockingGuard).toHaveBeenCalledWith(
      '2026-01-31',
      'financial',
    );
    expect(ledgerStorage.commit).not.toHaveBeenCalled();
  });
});
