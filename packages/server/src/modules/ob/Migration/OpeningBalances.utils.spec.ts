import { planOpeningBalance, OpeningAccount } from './OpeningBalances.utils';

const acc = (
  id: number,
  accountType: string,
  extra: Partial<OpeningAccount> = {},
): OpeningAccount => ({
  id,
  name: `A${id}`,
  accountType,
  slug: null,
  ...extra,
});

const CHECKING = acc(1, 'bank');
const SAVINGS = acc(2, 'bank');
const CARD = acc(3, 'credit-card');
const LOAN = acc(4, 'long-term-liability');
const AR = acc(5, 'accounts-receivable');
const AP = acc(6, 'accounts-payable');
const OBE = acc(7, 'equity', { slug: 'opening-balance-equity' });
const RENT = acc(8, 'expense');

const line = (account: OpeningAccount, debit = 0, credit = 0) => ({
  account,
  debitCents: debit,
  creditCents: credit,
});

describe('planOpeningBalance', () => {
  const ledger = new Map([
    [AR.id, 150000],
    [AP.id, -45000],
  ]);

  it('posts balance-sheet lines, skips A/R and A/P and plugs Opening Balance Equity (design worked example)', () => {
    const plan = planOpeningBalance({
      lines: [
        line(CHECKING, 1000000),
        line(SAVINGS, 250000),
        line(CARD, 0, 80000),
        line(LOAN, 0, 500000),
        line(AR, 150000),
        line(AP, 0, 45000),
      ],
      obeAccount: OBE,
      ledgerBalances: ledger,
    });
    expect(plan.errors).toEqual([]);
    expect(plan.tbMode).toBe(false);
    expect(plan.obeCreditCents).toBe(670000);
    expect(plan.journalLines).toEqual([
      { accountId: 1, debitCents: 1000000, creditCents: 0 },
      { accountId: 2, debitCents: 250000, creditCents: 0 },
      { accountId: 3, debitCents: 0, creditCents: 80000 },
      { accountId: 4, debitCents: 0, creditCents: 500000 },
      { accountId: 7, debitCents: 0, creditCents: 670000 },
    ]);
    const debits = plan.journalLines.reduce((s, l) => s + l.debitCents, 0);
    const credits = plan.journalLines.reduce((s, l) => s + l.creditCents, 0);
    expect(debits).toBe(credits);
    expect(plan.skipped.map((s) => s.accountId)).toEqual([5, 6]);
  });

  it('a full trial balance including Opening Balance Equity must balance', () => {
    const base = [
      line(CHECKING, 1000000),
      line(AR, 150000),
      line(AP, 0, 45000),
      line(LOAN, 0, 500000),
    ];
    const ok = planOpeningBalance({
      lines: [...base, line(OBE, 0, 605000)],
      obeAccount: OBE,
      ledgerBalances: ledger,
    });
    expect(ok.errors).toEqual([]);
    expect(ok.tbMode).toBe(true);
    // Journal OBE = 1,000,000 - 500,000 = 500,000; plus imported A/R 150,000 - A/P 45,000 -> 605,000.
    expect(ok.obeCreditCents).toBe(500000);
    const bad = planOpeningBalance({
      lines: [...base, line(OBE, 0, 600000)],
      obeAccount: OBE,
      ledgerBalances: ledger,
    });
    expect(bad.errors.map((e) => e.code)).toEqual([
      'OPENING_BALANCES_UNBALANCED',
    ]);
  });

  it('rejects A/R or A/P that differ from the imported open items unless forced', () => {
    const input = {
      lines: [line(CHECKING, 1000), line(AR, 99999)],
      obeAccount: OBE,
      ledgerBalances: ledger,
    };
    expect(planOpeningBalance(input).errors.map((e) => e.code)).toEqual([
      'AR_AP_MISMATCH',
    ]);
    const forced = planOpeningBalance({ ...input, force: true });
    expect(forced.errors).toEqual([]);
    expect(forced.warnings[0]).toMatch(/A1|imported/);
  });

  it('rejects income/expense accounts, two-sided lines, negatives and repeats', () => {
    const codes = planOpeningBalance({
      lines: [
        line(RENT, 100),
        line(CHECKING, 100, 100),
        line(SAVINGS, -5),
        line(CARD, 0, 10),
        line(CARD, 0, 20),
      ],
      obeAccount: OBE,
      ledgerBalances: new Map(),
    }).errors.map((e) => e.code);
    expect(codes).toEqual([
      'ACCOUNT_NOT_BALANCE_SHEET',
      'LINE_BOTH_SIDES',
      'AMOUNT_INVALID',
      'DUPLICATE_ACCOUNT',
    ]);
  });

  it('needs at least one non-zero line', () => {
    const plan = planOpeningBalance({
      lines: [line(CHECKING, 0, 0)],
      obeAccount: OBE,
      ledgerBalances: new Map(),
    });
    expect(plan.errors.map((e) => e.code)).toEqual(['NO_OPENING_BALANCES']);
  });
});
