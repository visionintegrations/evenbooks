import {
  BankDepositMatchType,
  depositMatchError,
} from './BankDepositMatchType.service';

/** A thenable query stub: every builder call returns itself, awaiting it resolves `result`. */
const q = (result: unknown) => {
  const b: any = {};
  for (const m of ['findById', 'whereNull', 'where', 'whereIn', 'forUpdate'])
    b[m] = jest.fn(() => b);
  b.first = jest.fn(() => Promise.resolve(result));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const service = (opts: {
  deposit: unknown;
  matched: unknown;
  lines: unknown[];
}) => {
  const inserts: unknown[] = [];
  const depositModel = () => ({ query: () => q(opts.deposit) });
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
  const s = new BankDepositMatchType(
    depositModel as any,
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

describe('C1 deposit match guard', () => {
  const deposit = { id: 7, depositAccountId: 10, total: 500 };

  it('allows money in on the deposit account', () => {
    expect(
      depositMatchError(deposit, false, [{ accountId: 10, amount: 500 }]),
    ).toBeNull();
  });

  it('refuses a deposit that is already matched', () => {
    expect(
      depositMatchError(deposit, true, [{ accountId: 10, amount: 500 }]),
    ).toBe('BANK_FEED_MATCH_ALREADY_MATCHED');
  });

  it('refuses a line on another bank account or money out', () => {
    expect(
      depositMatchError(deposit, false, [{ accountId: 11, amount: 500 }]),
    ).toBe('BANK_FEED_MATCH_ACCOUNT_MISMATCH');
    expect(
      depositMatchError(deposit, false, [{ accountId: 10, amount: -500 }]),
    ).toBe('BANK_FEED_MATCH_ACCOUNT_MISMATCH');
  });

  it('createMatchedTransaction links only after the checks pass', async () => {
    const ok = service({
      deposit,
      matched: undefined,
      lines: [{ id: 1, accountId: 10, amount: 500 }],
    });
    await ok.s.createMatchedTransaction([1], {
      referenceType: 'BankDeposit',
      referenceId: 7,
    } as any);
    expect(ok.inserts).toHaveLength(1);

    const twice = service({
      deposit,
      matched: { id: 3 },
      lines: [{ id: 1, accountId: 10, amount: 500 }],
    });
    expect(
      await codeOf(
        twice.s.createMatchedTransaction([1], {
          referenceType: 'BankDeposit',
          referenceId: 7,
        } as any),
      ),
    ).toBe('BANK_FEED_MATCH_ALREADY_MATCHED');
    expect(twice.inserts).toHaveLength(0);

    const other = service({
      deposit,
      matched: undefined,
      lines: [{ id: 1, accountId: 99, amount: 500 }],
    });
    expect(
      await codeOf(
        other.s.createMatchedTransaction([1], {
          referenceType: 'BankDeposit',
          referenceId: 7,
        } as any),
      ),
    ).toBe('BANK_FEED_MATCH_ACCOUNT_MISMATCH');
    expect(other.inserts).toHaveLength(0);
  });

  it('getMatchedTransaction refuses an already matched deposit', async () => {
    const { s } = service({ deposit, matched: { id: 3 }, lines: [] });
    expect(await codeOf(s.getMatchedTransaction(7))).toBe(
      'BANK_FEED_MATCH_ALREADY_MATCHED',
    );
  });
});
