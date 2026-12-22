import { flow } from 'fp-ts/function';
import { BalanceSheetFiltering } from '../modules/BalanceSheet/BalanceSheetFiltering';
import { ProfitLossSheetFilter } from '../modules/ProfitLossSheet/ProfitLossSheetFilter';
import { FinancialSheet } from './FinancialSheet';
import { FinancialSheetStructure } from './FinancialSheetStructure';

const money = (amount: number) => ({ amount });
const account = (id: number, fields: any, children?: any[]) => ({
  id,
  nodeType: 'ACCOUNT',
  ...fields,
  ...(children ? { children } : {}),
});

const ledger = (empty: boolean): any => ({
  isEmpty: () => empty,
  whereAccountsIds: () => ledger(true),
});

const run = (Filtering: any, query: any, nodes: any[]) => {
  const Sheet: any = flow(FinancialSheetStructure, Filtering)(FinancialSheet);
  const sheet = new Sheet();
  sheet.query = query;
  sheet.repository = {
    totalAccountsLedger: ledger(false),
    getAccountsIdsIncludingChildren: (id: number) => [id],
  };
  sheet.getSchemaNodeById = () => ({});
  return sheet.reportFilterPlugin(nodes);
};
const ids = (nodes: any[]): number[] =>
  nodes.flatMap((n) => [n.id, ...ids(n.children ?? [])]);

/** Sub-account 2 is zero now but had a prior amount; 3 is zero everywhere. */
const tree = (prior: (amount: number) => any) => [
  account(1, { total: money(100), ...prior(500) }, [
    account(2, { total: money(0), ...prior(500) }),
    account(3, { total: money(0), ...prior(0) }),
  ]),
];
const columns: [string, (amount: number) => any][] = [
  ['previous year', (a) => ({ previousYear: money(a) })],
  ['previous period', (a) => ({ previousPeriod: money(a) })],
  [
    'a date period',
    (a) => ({
      horizontalTotals: [{ total: money(a) }, { total: money(-a) }],
    }),
  ],
];

describe.each([
  ['Profit and Loss', ProfitLossSheetFilter],
  ['Balance Sheet', BalanceSheetFiltering],
])('%s without zero balances', (_name, Filtering) => {
  it.each(columns)('keeps an account with an amount in %s', (_c, prior) => {
    expect(ids(run(Filtering, { noneZero: true }, tree(prior)))).toEqual([
      1, 2,
    ]);
  });
});

describe('Profit and Loss without accounts that have no transactions', () => {
  it.each(columns)('keeps an account with an amount in %s', (_c, prior) => {
    const nodes = tree(prior);
    expect(
      ids(run(ProfitLossSheetFilter, { noneTransactions: true }, nodes)),
    ).toEqual([1, 2]);
  });
});
