import {
  allocateRuleSplit,
  buildPostingEntries,
  classifyFeedLine,
  isBalanced,
  resolvePostingLines,
  reversePostingEntries,
  VOID_INDEX_OFFSET,
} from './posting.utils';
import { toMilli } from './money';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const sum = (rows: any[], k: 'debit' | 'credit') =>
  rows.reduce((a, r) => a + toMilli(r[k]), 0);

const header = (over: any = {}) => ({
  id: 7,
  bankAccountId: 10,
  direction: 'out' as const,
  date: '2026-11-03',
  amount: 120,
  currencyCode: 'USD',
  payeeId: 55,
  referenceNo: '1043',
  userId: 1,
  ...over,
});

const normals = {
  10: 'debit',
  20: 'debit',
  21: 'debit',
  30: 'credit',
  40: 'debit',
};

describe('C1 buildPostingEntries', () => {
  it('money out, split: Dr each category / Cr bank (design example 1)', () => {
    const entries = buildPostingEntries(
      header(),
      [
        {
          index: 1,
          accountId: 20,
          amount: 80,
          trackingCategories: [{ categoryId: 1, optionId: 4 }],
        },
        { index: 2, accountId: 21, amount: 40 },
      ],
      normals,
    );
    expect(
      entries.map((e) => [e.accountId, e.debit, e.credit, e.index]),
    ).toEqual([
      [10, 0, 120, 1],
      [20, 80, 0, 2],
      [21, 40, 0, 3],
    ]);
    expect(entries[1].trackingCategories).toEqual([
      { categoryId: 1, optionId: 4 },
    ]);
    expect(entries[1].contactId).toBe(55);
    expect(entries[0].transactionType).toBe('BankFeedPosting');
    expect(entries[0].transactionId).toBe(7);
    expect(isBalanced(entries)).toBe(true);
  });

  it('money in: Dr bank / Cr category (design example 2)', () => {
    const entries = buildPostingEntries(
      header({ direction: 'in', amount: 500 }),
      [{ index: 1, accountId: 30, amount: 500 }],
      normals,
    );
    expect(entries.map((e) => [e.accountId, e.debit, e.credit])).toEqual([
      [10, 500, 0],
      [30, 0, 500],
    ]);
  });

  it('a negative split line posts on the other side and still balances', () => {
    const entries = buildPostingEntries(
      header({ amount: 90 }),
      [
        { index: 1, accountId: 20, amount: 100 },
        { index: 2, accountId: 21, amount: -10 },
      ],
      normals,
    );
    expect(entries[2]).toMatchObject({ debit: 0, credit: 10 });
    expect(sum(entries, 'debit')).toBe(sum(entries, 'credit'));
  });

  it('refuses lines that do not add up to the bank amount', () => {
    expect(
      codeOf(() =>
        buildPostingEntries(
          header(),
          [{ index: 1, accountId: 20, amount: 119.99 }],
          normals,
        ),
      ),
    ).toBe('BANK_FEED_POSTING_UNBALANCED');
  });

  it('void reverses every row, keeps the reference and shifts the index', () => {
    const entries = buildPostingEntries(
      header(),
      [{ index: 1, accountId: 20, amount: 120 }],
      normals,
    );
    const rev = reversePostingEntries(entries);
    expect(
      rev.map((e) => [e.accountId, e.debit, e.credit, e.index, e.note]),
    ).toEqual([
      [10, 120, 0, 1 + VOID_INDEX_OFFSET, 'Voided'],
      [20, 0, 120, 2 + VOID_INDEX_OFFSET, 'Voided'],
    ]);
    expect(rev[0].transactionId).toBe(7);
    // original + reversal nets every account to zero
    const net = new Map<number, number>();
    [...entries, ...rev].forEach((e) =>
      net.set(
        e.accountId!,
        (net.get(e.accountId!) ?? 0) + toMilli(e.debit) - toMilli(e.credit),
      ),
    );
    expect([...net.values()].every((v) => v === 0)).toBe(true);
  });
});

describe('C1 resolvePostingLines (add / split input)', () => {
  it('a single category takes the whole bank amount', () => {
    expect(resolvePostingLines({ accountId: 20 }, 120000)).toEqual([
      {
        accountId: 20,
        amountMilli: 120000,
        description: null,
        classId: null,
        locationId: null,
      },
    ]);
  });

  it('split lines must sum to the bank amount exactly (milli-units)', () => {
    expect(
      resolvePostingLines(
        {
          lines: [
            { accountId: 20, amount: 80.005 },
            { accountId: 21, amount: 39.995, classId: 3 },
          ],
        },
        120000,
      ).map((l) => [l.accountId, l.amountMilli, l.classId]),
    ).toEqual([
      [20, 80005, null],
      [21, 39995, 3],
    ]);
    expect(
      codeOf(() =>
        resolvePostingLines(
          {
            lines: [
              { accountId: 20, amount: 80 },
              { accountId: 21, amount: 40.01 },
            ],
          },
          120000,
        ),
      ),
    ).toBe('BANK_FEED_SPLIT_TOTAL_MISMATCH');
  });

  it('rejects empty, zero or account-less lines', () => {
    expect(codeOf(() => resolvePostingLines({}, 1000))).toBe(
      'BANK_FEED_SPLIT_LINE_INVALID',
    );
    expect(codeOf(() => resolvePostingLines({ lines: [] }, 1000))).toBe(
      'BANK_FEED_SPLIT_LINE_INVALID',
    );
    expect(
      codeOf(() =>
        resolvePostingLines(
          {
            lines: [
              { accountId: 20, amount: 0 },
              { accountId: 21, amount: 1 },
            ],
          },
          1000,
        ),
      ),
    ).toBe('BANK_FEED_SPLIT_LINE_INVALID');
    expect(
      codeOf(() =>
        resolvePostingLines({ lines: [{ amount: 1 } as any] }, 1000),
      ),
    ).toBe('BANK_FEED_SPLIT_LINE_INVALID');
  });
});

describe('C1 allocateRuleSplit', () => {
  it('percent: largest remainder so the parts always equal the bank amount (example 7)', () => {
    const parts = allocateRuleSplit(
      'percent',
      [
        { accountId: 20, percent: 60 },
        { accountId: 21, percent: 40 },
      ],
      100010,
    );
    expect(parts!.map((p) => p.amountMilli)).toEqual([60006, 40004]);
    const odd = allocateRuleSplit(
      'percent',
      [
        { accountId: 20, percent: 33.33 },
        { accountId: 21, percent: 33.33 },
        { accountId: 22, percent: 33.34 },
      ],
      100000,
    );
    expect(odd!.reduce((a, p) => a + p.amountMilli, 0)).toBe(100000);
  });

  it('percent must total 100', () => {
    expect(
      allocateRuleSplit('percent', [{ accountId: 20, percent: 50 }], 1000),
    ).toBeNull();
  });

  it('amount: fixed lines + one remainder line', () => {
    const parts = allocateRuleSplit(
      'amount',
      [
        { accountId: 20, amount: 25 },
        { accountId: 21, amount: null },
      ],
      100000,
    );
    expect(parts!.map((p) => p.amountMilli)).toEqual([25000, 75000]);
    // fixed lines larger than the bank amount: no suggestion
    expect(
      allocateRuleSplit(
        'amount',
        [{ accountId: 20, amount: 150 }, { accountId: 21 }],
        100000,
      ),
    ).toBeNull();
    // exactly one remainder line required
    expect(
      allocateRuleSplit('amount', [{ accountId: 20, amount: 1 }], 1000),
    ).toBeNull();
  });
});

describe('C1 classifyFeedLine', () => {
  it.each([
    [{ excludedAt: new Date() }, 'excluded'],
    [{ categorized: true }, 'categorized'],
    [{ matchedBankTransactions: [{ id: 1 }] }, 'categorized'],
    [{ categorized: false, matchedBankTransactions: [] }, 'review'],
  ])('%p -> %s', (line, status) => {
    expect(classifyFeedLine(line as any)).toBe(status);
  });
});
