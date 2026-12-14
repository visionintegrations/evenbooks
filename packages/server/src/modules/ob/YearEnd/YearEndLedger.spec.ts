import { addDaysIso } from './FiscalYear';
import { toMilli } from './fixed';
import {
  StatementRow,
  YearEndAccount,
  adjustStatementRows,
  closingRows,
  groupKey,
  profitAndLossNet,
} from './YearEndLedger';

const SALES = 1;
const OFFICE = 2;
const BANK = 3;
const RE = 4;
const ACCOUNTS: YearEndAccount[] = [
  { id: SALES, slug: 'sales', accountParentType: 'income' },
  { id: OFFICE, slug: 'office-expenses', accountParentType: 'expense' },
  { id: BANK, slug: 'bank-account', accountParentType: 'current-asset' },
  { id: RE, slug: 'retained-earnings', accountParentType: 'equity' },
];

interface Txn {
  date: string;
  accountId: number;
  credit: string;
  debit: string;
}
const txn = (date: string, amount: string, income: boolean): Txn[] =>
  income
    ? [
        { date, accountId: BANK, debit: amount, credit: '0' },
        { date, accountId: SALES, debit: '0', credit: amount },
      ]
    : [
        { date, accountId: OFFICE, debit: amount, credit: '0' },
        { date, accountId: BANK, debit: '0', credit: amount },
      ];

// Worked example from the design note, plus a second year so two boundaries are crossed.
const LEDGER: Txn[] = [
  ...txn('2026-02-10', '1000.000', true),
  ...txn('2026-03-05', '300.000', false),
  ...txn('2026-05-01', '500.000', true),
  ...txn('2027-03-31', '0.100', true),
  ...txn('2027-04-01', '0.200', false),
  { date: '2026-06-01', accountId: RE, debit: '0', credit: '50.000' }, // posted to RE directly
  { date: '2026-06-01', accountId: BANK, debit: '50.000', credit: '0' },
];

function sum(txns: Txn[], key: (t: Txn) => string | undefined): StatementRow[] {
  const by = new Map<string, StatementRow>();
  for (const t of txns) {
    const date = key(t);
    const k = `${t.accountId}|${date ?? ''}`;
    const row = by.get(k) ?? {
      accountId: t.accountId,
      credit: '0',
      debit: '0',
      ...(date ? { date } : {}),
    };
    row.credit = String(Number(toMilli(row.credit) + toMilli(t.credit)) / 1000);
    row.debit = String(Number(toMilli(row.debit) + toMilli(t.debit)) / 1000);
    by.set(k, row);
  }
  return [...by.values()];
}
const closingTotals = async (to: string) =>
  sum(
    LEDGER.filter((t) => t.date <= to),
    () => undefined,
  );
const grouped = (from: string, to: string, groupBy: string) =>
  sum(
    LEDGER.filter((t) => t.date >= from && t.date <= to),
    (t) => groupKey(t.date, groupBy),
  );

/** normal-signed (credit - debit) balance per account, in thousandths */
function balances(rows: StatementRow[]): Map<number, bigint> {
  const m = new Map<number, bigint>();
  for (const r of rows)
    m.set(
      r.accountId,
      (m.get(r.accountId) ?? 0n) + toMilli(r.credit) - toMilli(r.debit),
    );
  return m;
}
const ctx = (
  extra: Partial<Parameters<typeof adjustStatementRows>[1]> = {},
) => ({
  toDate: '2026-06-30',
  accounts: ACCOUNTS,
  closingTotals,
  ...extra,
});

describe('YearEndLedger', () => {
  it('closing rows balance and zero each account into retained earnings', () => {
    const net = new Map<number, bigint>([
      [SALES, 1000000n],
      [OFFICE, -300000n],
    ]);
    const rows = closingRows(
      net,
      new Map(ACCOUNTS.map((a) => [a.id, a])),
      ACCOUNTS[3],
    );
    const b = balances(rows);
    expect(b.get(SALES)).toBe(-1000000n);
    expect(b.get(OFFICE)).toBe(300000n);
    expect(b.get(RE)).toBe(700000n);
    expect([...b.values()].reduce((a, c) => a + c, 0n)).toBe(0n);
    expect(closingRows(new Map([[SALES, 0n]]), new Map(), ACCOUNTS[3])).toEqual(
      [],
    );
  });

  it('worked example: April year, as of 2026-06-30 -> RE 700 + 50 posted, net income 500', async () => {
    const raw = await closingTotals('2026-06-30');
    const adjusted = await adjustStatementRows(raw, ctx(), 4);
    const b = balances(adjusted);
    expect(b.get(RE)).toBe(750000n);
    const netIncome = (b.get(SALES) ?? 0n) + (b.get(OFFICE) ?? 0n);
    expect(netIncome).toBe(500000n);
    // Total of all balances is unchanged (the virtual entry balances).
    const total = (m: Map<number, bigint>) =>
      [...m.values()].reduce((a, c) => a + c, 0n);
    expect(total(b)).toBe(total(balances(raw)));
  });

  it('January year: nothing before 2026 so nothing to close', async () => {
    const raw = await closingTotals('2026-06-30');
    expect(await adjustStatementRows(raw, ctx(), 1)).toEqual(raw);
  });

  it('every earlier fiscal year rolls into retained earnings', async () => {
    const raw = await closingTotals('2027-04-30');
    const b = balances(
      await adjustStatementRows(raw, ctx({ toDate: '2027-04-30' }), 4),
    );
    // Closed: 1000 - 300 (FY to 2026-03) + 500 + 0.1 (FY to 2027-03); current year: -0.2
    expect(b.get(RE)).toBe(1200100n + 50000n);
    expect((b.get(SALES) ?? 0n) + (b.get(OFFICE) ?? 0n)).toBe(-200n);
  });

  it('leaves rows alone without a retained-earnings account', async () => {
    const raw = await closingTotals('2027-06-30');
    const accounts = ACCOUNTS.filter((a) => a.id !== RE);
    expect(
      await adjustStatementRows(
        raw,
        ctx({ accounts, toDate: '2027-06-30' }),
        4,
      ),
    ).toEqual(raw);
  });

  it('accepts Date objects for toDate', async () => {
    const raw = await closingTotals('2026-06-30');
    const b = balances(
      await adjustStatementRows(raw, ctx({ toDate: new Date(2026, 5, 30) }), 4),
    );
    expect(b.get(RE)).toBe(750000n);
  });

  it.each(['month', 'day', 'year'])(
    'grouped %s periods across two boundaries agree with the as-of figures at every period end',
    async (groupBy) => {
      const from = '2025-11-01';
      const to = '2027-06-30';
      const opening = await adjustStatementRows(
        await closingTotals(addDaysIso(from, -1)),
        ctx({ toDate: addDaysIso(from, -1) }),
        4,
      );
      const periods = await adjustStatementRows(
        grouped(from, to, groupBy),
        ctx({ fromDate: from, toDate: to, groupBy }),
        4,
      );
      const checkDates =
        groupBy === 'year'
          ? ['2025-12-31', '2026-12-31']
          : [
              '2026-01-31',
              '2026-03-31',
              '2026-04-30',
              '2026-06-30',
              '2027-03-31',
              '2027-04-30',
              '2027-06-30',
            ];
      for (const d of checkDates) {
        const key = groupKey(d, groupBy);
        const cumulative = balances([
          ...opening,
          ...periods.filter((r) => String(r.date) <= key),
        ]);
        const asOf = balances(
          await adjustStatementRows(
            await closingTotals(d),
            ctx({ toDate: d }),
            4,
          ),
        );
        for (const id of [SALES, OFFICE, BANK, RE]) {
          expect([d, id, cumulative.get(id) ?? 0n]).toEqual([
            d,
            id,
            asOf.get(id) ?? 0n,
          ]);
        }
      }
    },
  );

  it('profitAndLossNet ignores balance-sheet accounts', () => {
    const net = profitAndLossNet(
      [
        { accountId: SALES, credit: '10.5', debit: '0' },
        { accountId: BANK, credit: '0', debit: '10.5' },
      ],
      new Set([SALES, OFFICE]),
    );
    expect([...net.entries()]).toEqual([[SALES, 10500n]]);
  });
});
