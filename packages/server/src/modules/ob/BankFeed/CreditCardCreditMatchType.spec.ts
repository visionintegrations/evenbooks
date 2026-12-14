import {
  CREDIT_CARD_CREDIT_MATCH_TYPE,
  CreditCardCreditMatchType,
} from './CreditCardCreditMatchType.service';

/** A thenable query stub: every builder call returns itself, awaiting it resolves `result`. */
const q = (result: unknown) => {
  const b: any = {};
  for (const m of [
    'findById',
    'whereNull',
    'where',
    'whereIn',
    'whereNotIn',
    'forUpdate',
    'select',
    'onBuild',
    'orderBy',
    'limit',
  ])
    b[m] = jest.fn(() => b);
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const service = (opts: {
  credit: unknown;
  matched: unknown;
  lines: unknown[];
}) => {
  const inserts: unknown[] = [];
  const creditModel = () => ({ query: () => q(opts.credit) });
  const matchedModel = () => ({
    query: () => ({
      ...q(opts.matched),
      insert: (row: unknown) => {
        inserts.push(row);
        return Promise.resolve(row);
      },
    }),
  });
  const uncategorizedModel = () => ({ query: () => q(opts.lines) });
  const s = new CreditCardCreditMatchType(
    creditModel as any,
    matchedModel as any,
    uncategorizedModel as any,
  );
  return { s, inserts };
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

const dto = { referenceType: 'CreditCardCredit', referenceId: 9 } as any;

describe('M8 P2 card credit match type', () => {
  const credit = {
    id: 9,
    cardAccountId: 30,
    total: 80,
    creditDate: '2026-12-10',
    referenceNo: 'CC-1',
  };

  it('uses the CreditCardCredit reference type', () => {
    expect(CREDIT_CARD_CREDIT_MATCH_TYPE).toBe('CreditCardCredit');
  });

  it('links money in on the card account', async () => {
    const ok = service({
      credit,
      matched: undefined,
      lines: [{ id: 1, accountId: 30, amount: 80 }],
    });
    await ok.s.createMatchedTransaction([1], dto);
    expect(ok.inserts).toHaveLength(1);
  });

  it('refuses money out, another account, or a credit already matched', async () => {
    for (const [lines, matched, code] of [
      [
        [{ id: 1, accountId: 30, amount: -80 }],
        undefined,
        'BANK_FEED_MATCH_ACCOUNT_MISMATCH',
      ],
      [
        [{ id: 1, accountId: 31, amount: 80 }],
        undefined,
        'BANK_FEED_MATCH_ACCOUNT_MISMATCH',
      ],
      [
        [{ id: 1, accountId: 30, amount: 80 }],
        { id: 3 },
        'BANK_FEED_MATCH_ALREADY_MATCHED',
      ],
    ] as const) {
      const t = service({ credit, matched, lines: lines as any });
      expect(await codeOf(t.s.createMatchedTransaction([1], dto))).toBe(code);
      expect(t.inserts).toHaveLength(0);
    }
  });

  it('refuses a voided or unknown credit', async () => {
    const t = service({
      credit: undefined,
      matched: undefined,
      lines: [{ id: 1, accountId: 30, amount: 80 }],
    });
    expect(await codeOf(t.s.createMatchedTransaction([1], dto))).toBe(
      'BANK_FEED_MATCH_ACCOUNT_MISMATCH',
    );
    expect(await t.s.getMatchedTransaction(9)).toBeNull();
  });

  it('candidates carry the card account, total and date', async () => {
    const t = service({ credit: [credit], matched: [], lines: [] });
    const list = await t.s.getMatchedTransactions({ accountId: 30 });
    expect(list).toEqual([
      expect.objectContaining({
        amount: 80,
        date: '2026-12-10',
        transactionId: 9,
        transactionType: 'CreditCardCredit',
        transactionNo: 'CC-1',
      }),
    ]);
  });
});
