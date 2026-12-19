import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReport } from '../parse/ReportParser';
import { compareReport, CompareInput } from './Comparer';
import { collectAccounts, contactKey } from '../TieOutReports.service';
import { resultToCsv, csvText } from '../csv';
import { EngineAccount, EngineReport, TieOutReport } from '../TieOut.types';

const fixture = (name: string) =>
  readFileSync(join(__dirname, '..', 'parse', '__fixtures__', name));

const accounts: EngineAccount[] = [
  {
    id: 1,
    name: 'Operating Checking',
    fullName: 'Operating Checking',
    code: null,
    slug: null,
  },
  {
    id: 2,
    name: 'Payroll Account',
    fullName: 'Payroll Account',
    code: null,
    slug: null,
  },
  {
    id: 3,
    name: 'Accounts Receivable',
    fullName: 'Accounts Receivable',
    code: null,
    slug: 'accounts-receivable',
  },
  { id: 4, name: 'Ovens', fullName: 'Ovens', code: null, slug: null },
  {
    id: 5,
    name: 'Accumulated Depreciation',
    fullName: 'Ovens:Accumulated Depreciation',
    code: null,
    slug: null,
  },
  {
    id: 6,
    name: 'Accounts Payable',
    fullName: 'Accounts Payable',
    code: null,
    slug: 'accounts-payable',
  },
  {
    id: 7,
    name: 'Owner Equity Opening',
    fullName: 'Owner Equity Opening',
    code: null,
    slug: 'opening-balance-equity',
  },
  {
    id: 8,
    name: 'Retained Earnings',
    fullName: 'Retained Earnings',
    code: null,
    slug: 'retained-earnings',
  },
  {
    id: 9,
    name: 'Sales of Bread',
    fullName: 'Sales of Bread',
    code: '4000',
    slug: null,
  },
  { id: 10, name: 'Unused', fullName: 'Unused', code: null, slug: null },
];

const engine = (
  accountsCents: Record<number, bigint[]>,
  totals: Record<string, bigint[]>,
  extra: Partial<EngineReport> = {},
): EngineReport => ({
  accounts: new Map(
    Object.entries(accountsCents).map(([k, v]) => [Number(k), v]),
  ),
  contacts: new Map(),
  totals,
  subCent: new Set(),
  ...extra,
});

const input = (
  report: TieOutReport,
  file: string,
  eng: EngineReport,
  more: Partial<CompareInput> = {},
): CompareInput => ({
  parsed: parseReport(report, fixture(file)),
  engine: eng,
  accounts,
  contacts: [],
  links: new Map([
    ['accounts receivable (a/r)', 3],
    ['accounts payable (a/p)', 6],
  ]),
  manual: {},
  ...more,
});

const tbEngine = () =>
  engine(
    {
      1: [800000n, 0n],
      2: [150000n, 0n],
      3: [200000n, 0n],
      4: [1000000n, 0n],
      5: [0n, 250000n],
      6: [0n, 120000n],
      7: [0n, 861200n],
      9: [0n, 918800n],
    },
    { total: [2150000n, 2150000n] },
  );

describe('M3 comparer: trial balance', () => {
  it('ties when every line and total agree, reporting the rule per line', () => {
    const r = compareReport(
      input('trial-balance', 'trial_balance.csv', tbEngine()),
    );
    expect(r.ties).toBe(true);
    expect(r.counts).toMatchObject({
      differences: 0,
      unmatched_qbo: 0,
      unmatched_evenbooks: 0,
    });
    const rule = (label: string) =>
      r.lines.find((l) => l.qbo_label === label)?.match_rule;
    expect(rule('Accounts Receivable (A/R)')).toBe('external-id');
    expect(rule('Opening Balance Equity')).toBe('fixed');
    expect(rule('Operating Checking')).toBe('name');
    expect(rule('Ovens:Accumulated Depreciation')).toBe('name');
    expect(rule('4000 Bread Sales')).toBe('number');
    expect(r.totals[0]).toMatchObject({
      status: 'match',
      qbo: ['21500.00', '21500.00'],
    });
  });

  it('reports a one-cent difference and does not tie', () => {
    const e = tbEngine();
    e.accounts.set(1, [800001n, 0n]);
    e.totals.total = [2150001n, 2150000n];
    const r = compareReport(input('trial-balance', 'trial_balance.csv', e));
    expect(r.ties).toBe(false);
    const line = r.lines.find((l) => l.qbo_label === 'Operating Checking');
    expect(line).toMatchObject({ status: 'diff', diff: ['0.01', '0.00'] });
    expect(r.counts.differences).toBe(2);
  });

  it('lists unmatched lines on both sides; manual mapping fixes them', () => {
    const e = tbEngine();
    e.accounts.delete(2);
    e.accounts.set(10, [150000n, 0n]);
    const noPayroll = accounts.filter((a) => a.id !== 2);
    const r = compareReport({
      ...input('trial-balance', 'trial_balance.csv', e),
      accounts: noPayroll,
    });
    expect(r.ties).toBe(false);
    expect(r.unmatched_qbo.map((l) => l.qbo_label)).toEqual([
      'Payroll Account',
    ]);
    expect(r.unmatched_evenbooks.map((u) => u.account_id)).toEqual([10]);
    const key = r.unmatched_qbo[0].qbo_key;
    const fixed = compareReport({
      ...input('trial-balance', 'trial_balance.csv', e, {
        manual: { [key]: 10 },
      }),
      accounts: noPayroll,
    });
    expect(fixed.ties).toBe(true);
    expect(fixed.lines.find((l) => l.qbo_key === key)?.match_rule).toBe(
      'manual',
    );
  });

  it('matches each Evenbooks account at most once', () => {
    const r = compareReport(
      input('trial-balance', 'trial_balance.csv', tbEngine(), {
        manual: { r7: 1 },
      }),
    );
    // r6 is Operating Checking; pointing r7 and r8 at its account leaves r8 unmatched.
    const second = compareReport(
      input('trial-balance', 'trial_balance.csv', tbEngine(), {
        manual: { r7: 1, r8: 1 },
      }),
    );
    expect(r.lines.filter((l) => l.account_id === 1)).toHaveLength(1);
    expect(second.unmatched_qbo.map((l) => l.qbo_key)).toContain('r8');
  });

  it('notes sub-cent residue without failing', () => {
    const e = tbEngine();
    e.subCent.add('a1');
    const r = compareReport(input('trial-balance', 'trial_balance.csv', e));
    expect(r.ties).toBe(true);
    expect(r.lines.find((l) => l.account_id === 1)?.notes[0]).toMatch(
      /fraction of a cent/,
    );
  });

  it('zero-amount unmatched QuickBooks lines are listed but do not fail', () => {
    const file = Buffer.from(
      [
        'Co',
        'Trial Balance',
        'As of March 31, 2026',
        '',
        ',Debit,Credit',
        'Nowhere Account,0.00,',
        'TOTAL,0.00,0.00',
      ].join('\n'),
    );
    const r = compareReport({
      ...input(
        'trial-balance',
        'trial_balance.csv',
        engine({}, { total: [0n, 0n] }),
      ),
      parsed: parseReport('trial-balance', file),
    });
    expect(r.unmatched_qbo).toHaveLength(1);
    expect(r.ties).toBe(true);
  });
});

describe('M3 comparer: balance sheet and P&L', () => {
  const bsEngine = (re: bigint, ni: bigint) =>
    engine(
      {
        1: [800000n],
        2: [150000n],
        3: [200000n],
        4: [1000000n],
        5: [-250000n],
        6: [120000n],
        7: [861200n],
        8: [re],
      },
      {
        assets: [1900000n],
        liabilities: [120000n],
        equity: [1780000n],
        liabilities_equity: [1900000n],
      },
      { netIncome: ni },
    );

  it('compares retained earnings and net income separately when both agree', () => {
    const r = compareReport(
      input('balance-sheet', 'balance_sheet.csv', bsEngine(0n, 918800n)),
    );
    expect(r.ties).toBe(true);
    expect(r.lines.find((l) => l.qbo_label === 'Net Income')).toMatchObject({
      status: 'match',
      match_rule: 'total',
    });
    expect(r.lines.find((l) => l.qbo_label === 'Ovens')?.evenbooks).toEqual([
      '10000.00',
    ]);
  });

  it('combines retained earnings + net income when the split differs', () => {
    const r = compareReport(
      input('balance-sheet', 'balance_sheet.csv', bsEngine(500000n, 418800n)),
    );
    const combined = r.lines.find((l) => l.kind === 'combined');
    expect(combined).toMatchObject({
      qbo: ['9188.00'],
      evenbooks: ['9188.00'],
      status: 'match',
    });
    expect(
      r.lines.find((l) => l.qbo_label === 'Retained Earnings'),
    ).toBeUndefined();
    expect(r.ties).toBe(true);
  });

  it('flags an uploaded balance sheet that does not balance', () => {
    const text = fixture('balance_sheet.csv')
      .toString()
      .replace('TOTAL ASSETS,"$19,000.00"', 'TOTAL ASSETS,"$19,000.01"');
    const r = compareReport({
      ...input('balance-sheet', 'balance_sheet.csv', bsEngine(0n, 918800n)),
      parsed: parseReport('balance-sheet', Buffer.from(text)),
    });
    expect(r.ties).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/does not balance/);
  });

  it('reads "Total for <X>" as the same total as "Total <X>"', () => {
    const text = fixture('balance_sheet.csv')
      .toString()
      .replace('TOTAL ASSETS,', 'Total for Assets,')
      .replace('   Total Liabilities,', '   Total for Liabilities,');
    const r = compareReport({
      ...input('balance-sheet', 'balance_sheet.csv', bsEngine(0n, 918800n)),
      parsed: parseReport('balance-sheet', Buffer.from(text)),
    });
    expect(r.totals.find((t) => t.key === 'assets')).toMatchObject({
      status: 'match',
      qbo: ['19000.00'],
    });
    expect(r.totals.find((t) => t.key === 'liabilities')).toMatchObject({
      status: 'match',
      qbo: ['1200.00'],
    });
    expect(r.ties).toBe(true);
  });

  it('does not tie when a grand total is missing from the file', () => {
    const text = fixture('balance_sheet.csv')
      .toString()
      .replace(/^TOTAL ASSETS,.*\r?\n/m, '');
    const r = compareReport({
      ...input('balance-sheet', 'balance_sheet.csv', bsEngine(0n, 918800n)),
      parsed: parseReport('balance-sheet', Buffer.from(text)),
    });
    expect(r.totals.find((t) => t.key === 'assets')).toMatchObject({
      status: 'missing',
      qbo: null,
    });
    expect(r.ties).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/no "Total assets" row/);
  });

  it('compares P&L report totals', () => {
    const plAccounts: EngineAccount[] = [
      'Bread Sales',
      'Catering Income',
      'Wholesale',
      'Flour and Ingredients',
      'Rent',
      'Utilities',
      'Refunds Issued',
      'Interest Earned',
      'Bank Fees',
    ].map((name, i) => ({
      id: 100 + i,
      name,
      fullName: name,
      code: null,
      slug: null,
    }));
    plAccounts.push({
      id: 120,
      name: 'Cafe Accounts',
      fullName: 'Wholesale:Cafe Accounts',
      code: null,
      slug: null,
    });
    const amounts = [
      1250000n,
      325050n,
      10000n,
      420000n,
      300000n,
      45025n,
      -5000n,
      1275n,
      -2500n,
    ];
    const e = engine(
      Object.fromEntries([
        ...amounts.map((a, i) => [100 + i, [a]]),
        [120, [90000n]],
      ]),
      {
        income: [1675050n],
        cogs: [420000n],
        gross_profit: [1255050n],
        expenses: [340025n],
        net_operating_income: [915025n],
        other_income: [1275n],
        other_expenses: [-2500n],
        net_other_income: [3775n],
        net_income: [918800n],
      },
    );
    const r = compareReport({
      ...input('profit-loss', 'profit_and_loss.csv', e),
      accounts: plAccounts,
    });
    expect(r.unmatched_qbo).toEqual([]);
    expect(r.totals.every((t) => t.status === 'match')).toBe(true);
    expect(r.ties).toBe(true);
    e.totals.net_income = [918700n];
    expect(
      compareReport({
        ...input('profit-loss', 'profit_and_loss.csv', e),
        accounts: plAccounts,
      }).ties,
    ).toBe(false);
  });
});

describe('M3 comparer: aging', () => {
  it('matches contacts by external id and name across six columns', () => {
    const contacts = [
      { id: 1, name: 'Corner Market' },
      { id: 2, name: 'Hilltop Diner' },
      { id: 3, name: 'Banquets' },
    ];
    const e: EngineReport = {
      accounts: new Map(),
      contacts: new Map([
        [contactKey('Corner Market'), [50000n, 0n, 0n, 0n, 0n, 50000n]],
        [contactKey('Hilltop Diner'), [0n, 75000n, 25000n, 0n, 0n, 100000n]],
        [contactKey('Banquets'), [0n, 0n, 0n, 30000n, 20000n, 50000n]],
      ]),
      totals: { total: [50000n, 75000n, 25000n, 30000n, 20000n, 200000n] },
      subCent: new Set(),
    };
    const r = compareReport({
      ...input('ar-aging', 'ar_aging.csv', e),
      contacts,
      links: new Map([['riverside hotel:riverside hotel banquets', 3]]),
    });
    expect(r.ties).toBe(true);
    expect(r.lines.find((l) => l.contact_id === 3)?.match_rule).toBe(
      'external-id',
    );
    expect(r.lines.find((l) => l.contact_id === 2)?.match_rule).toBe('name');
  });
});

describe('M3 engine flattening and CSV export', () => {
  it('subtracts sub-account totals so each account carries its own amount', () => {
    const out: EngineReport = {
      accounts: new Map(),
      contacts: new Map(),
      totals: {},
      subCent: new Set(),
    };
    collectAccounts(
      [
        {
          id: 'ASSETS',
          nodeType: 'AGGREGATE',
          children: [
            {
              id: 4,
              nodeType: 'ACCOUNT',
              total: { amount: 7500 },
              children: [
                { id: 5, nodeType: 'ACCOUNT', total: { amount: -2500.005 } },
              ],
            },
          ],
        },
      ],
      out,
      (n) => n.total?.amount,
      (n) => n.nodeType === 'ACCOUNT',
    );
    expect(out.accounts.get(4)).toEqual([1000000n]);
    expect(out.accounts.get(5)).toEqual([-250000n]);
    expect(out.subCent.has('a5')).toBe(true);
  });

  it('escapes formula-looking text but leaves amounts as numbers', () => {
    expect(csvText('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvText('@cmd')).toBe("'@cmd");
    expect(csvText('-Rent')).toBe("'-Rent");
    expect(csvText('Rent, Office')).toBe('"Rent, Office"');
    const r = compareReport(
      input('trial-balance', 'trial_balance.csv', tbEngine()),
    );
    r.lines[0].qbo_label = '=1+1';
    r.lines[0].diff = ['-5.00', '0.00'];
    const text = resultToCsv(r);
    expect(text).toContain("'=1+1");
    expect(text).toContain(',-5.00,');
    expect(text.split('\r\n')[0]).toMatch(/^Section,QuickBooks line/);
  });

  it('escapes the program name in the header cells', () => {
    const r = compareReport(
      input('trial-balance', 'trial_balance.csv', tbEngine()),
    );
    const formula = resultToCsv(r, '=1+1').split('\r\n')[0];
    expect(formula).toContain("'=1+1 account or contact");
    expect(formula).not.toMatch(/(^|,)=1\+1/);
    const quoted = resultToCsv(r, 'A, "B"').split('\r\n')[0];
    expect(quoted).toContain('"A, ""B"" account or contact"');
    const cells = resultToCsv(r, 'A, "B"').split('\r\n')[0];
    expect(cells.startsWith('Section,QuickBooks line,"A, ""B""')).toBe(true);
  });
});
