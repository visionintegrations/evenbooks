import { primaryDimensionsFor } from '../PrimaryDimensions/PrimaryDimensions.testing';
import { BankFeedPostingService } from './BankFeedPosting.service';

/** A thenable query stub: every builder call returns itself, awaiting it resolves `result`. */
const q = (result: unknown, calls: string[]) => {
  const b: any = {};
  for (const m of [
    'findById',
    'where',
    'whereIn',
    'forUpdate',
    'withGraphFetched',
    'patch',
  ])
    b[m] = jest.fn(() => {
      calls.push(m);
      return b;
    });
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const build = (line: unknown) => {
  const trx = { id: 'trx' } as any;
  const calls: string[] = [];
  const queryTrx: unknown[] = [];
  const uow = { withTransaction: jest.fn((work: any) => work(trx)) };
  const uncategorizedModel = () => ({
    query: (t?: unknown) => {
      queryTrx.push(t);
      return q(line, calls);
    },
  });
  const matcher = { matchTransaction: jest.fn(() => Promise.resolve()) };
  const uncategorizeService = {
    uncategorize: jest.fn(() => Promise.resolve([])),
  };
  const unmatchService = {
    unmatchMatchedTransaction: jest.fn(() => Promise.resolve()),
  };
  const s = new BankFeedPostingService(
    uow as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    uncategorizeService as any,
    unmatchService as any,
    (() => ({})) as any,
    (() => ({})) as any,
    (() => ({})) as any,
    uncategorizedModel as any,
    (() => ({})) as any,
    matcher as any,
    (() => ({})) as any,
    (() => ({})) as any,
    primaryDimensionsFor().service,
  );
  return {
    s,
    trx,
    calls,
    queryTrx,
    matcher,
    uncategorizeService,
    unmatchService,
  };
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const matches = [{ referenceType: 'Expense', referenceId: 3 }] as any;

describe('C1 match: only a For review line can be matched', () => {
  it('refuses a line that is already categorized (no double count)', async () => {
    const t = build({ id: 1, categorized: true, matchedBankTransactions: [] });
    expect(await codeOf(t.s.match(1, matches))).toBe(
      'BANK_FEED_LINE_NOT_IN_REVIEW',
    );
    expect(t.matcher.matchTransaction).not.toHaveBeenCalled();
  });

  it('refuses a line that is already matched or excluded', async () => {
    const m = build({ id: 1, matchedBankTransactions: [{ id: 4 }] });
    expect(await codeOf(m.s.match(1, matches))).toBe(
      'BANK_FEED_LINE_NOT_IN_REVIEW',
    );
    const x = build({ id: 1, excludedAt: '2026-01-01' });
    expect(await codeOf(x.s.match(1, matches))).toBe(
      'BANK_FEED_LINE_NOT_IN_REVIEW',
    );
  });

  it('locks the line, then matches in the same transaction', async () => {
    const t = build({ id: 1, matchedBankTransactions: [] });
    expect(await t.s.match(1, matches)).toEqual({
      id: 1,
      status: 'categorized',
    });
    expect(t.calls).toContain('forUpdate');
    expect(t.queryTrx).toEqual([t.trx]);
    expect(t.matcher.matchTransaction).toHaveBeenCalledWith(1, matches, t.trx);
  });
});

describe('C1 undo: reads the line under lock in the same transaction', () => {
  it('uncategorizes a categorized line inside the transaction', async () => {
    const t = build({ id: 1, categorized: true, matchedBankTransactions: [] });
    expect(await t.s.undo(1)).toEqual({ id: 1, status: 'review' });
    expect(t.calls).toContain('forUpdate');
    expect(t.queryTrx[0]).toBe(t.trx);
    expect(t.uncategorizeService.uncategorize).toHaveBeenCalledWith(1, t.trx);
  });

  it('unmatches a matched line inside the transaction', async () => {
    const t = build({ id: 1, matchedBankTransactions: [{ id: 4 }] });
    await t.s.undo(1);
    expect(t.unmatchService.unmatchMatchedTransaction).toHaveBeenCalledWith(
      1,
      t.trx,
    );
  });

  it('refuses a For review line', async () => {
    const t = build({ id: 1, matchedBankTransactions: [] });
    expect(await codeOf(t.s.undo(1))).toBe('BANK_FEED_NOTHING_TO_UNDO');
  });
});
