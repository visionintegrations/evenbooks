import { ServiceError } from '@/modules/Items/ServiceError';
import { BUDGET_ERRORS } from './budgetMath';
import {
  AccountColumnSums,
  ColumnDef,
  buildPnlColumns,
} from '../Reports/pnlColumns';
import {
  AccountInfo,
  CellValue,
  ReportColumn,
  ReportRow,
} from '../Reports/report.types';

/**
 * Evenbooks M7.4c: Budget overview and Budget vs. actuals in the P&L layout.
 * Both reuse the C3 P&L projection (`buildPnlColumns`) so every column is
 * exact and Total is the sum of its columns.
 */
export interface BudgetReportColumn extends ReportColumn {
  /** Header band of a column group (period, subdivision or "Total"). */
  group?: string;
}

const HIDDEN_KEY = '__all';
const TOTAL = 'total';

const withHidden = (groups: ColumnDef[]): ColumnDef[] =>
  groups.length ? groups : [{ key: HIDDEN_KEY, label: 'Total' }];

const dropHidden = (row: ReportRow): ReportRow => {
  const cells = { ...row.cells };
  delete cells[HIDDEN_KEY];
  return {
    id: row.id,
    rowType: row.rowType,
    cells,
    ...(row.children ? { children: row.children.map(dropHidden) } : {}),
  };
};

/** Budget overview: budget amounts per account and column, plus Total. */
export const buildBudgetOverview = (
  accounts: AccountInfo[],
  budgetSums: AccountColumnSums,
  groups: ColumnDef[],
): { columns: BudgetReportColumn[]; rows: ReportRow[] } => {
  const built = buildPnlColumns(accounts, budgetSums, {
    columns: withHidden(groups),
    showRows: 'nonzero',
  });
  return {
    columns: built.columns.filter((c) => c.key !== HIDDEN_KEY),
    rows: built.rows.map(dropHidden),
  };
};

/** Percent of budget with two decimals, half away from zero; null when the budget is 0. */
export const percentOfBudget = (
  actual: number,
  budget: number,
): number | null => {
  const b = BigInt(Math.round(budget * 100));
  if (b === 0n) return null;
  const a = BigInt(Math.round(actual * 100));
  const scaled = a * 1000000n; // percent with 2 decimals = a / b * 100 * 100
  const negative = scaled < 0n !== b < 0n;
  const absNum = scaled < 0n ? -scaled : scaled;
  const absDen = b < 0n ? -b : b;
  const q = (absNum / absDen + 50n) / 100n; // round to hundredths of a percent
  const value = Number(q) / 100;
  return negative && value !== 0 ? -value : value;
};

/** Subtracts two cent-exact JSON numbers without float noise. */
const minus = (a: number, b: number): number =>
  (Math.round(a * 100) - Math.round(b * 100)) / 100;

const num = (v: CellValue | undefined): number =>
  typeof v === 'number' ? v : 0;

/**
 * Budget vs. actuals: for each group (period or subdivision, then Total) the
 * columns Budget, Actual, Over budget (actual - budget) and % of budget.
 */
export const buildBudgetVsActuals = (
  accounts: AccountInfo[],
  budgetSums: AccountColumnSums,
  actualSums: AccountColumnSums,
  groups: ColumnDef[],
): { columns: BudgetReportColumn[]; rows: ReportRow[] } => {
  const columnsIn = withHidden(groups);
  const budget = buildPnlColumns(accounts, budgetSums, {
    columns: columnsIn,
    showRows: 'all',
  });
  const actual = buildPnlColumns(accounts, actualSums, {
    columns: columnsIn,
    showRows: 'all',
  });
  const groupDefs = [
    ...groups.map((g) => ({ key: g.key, label: g.label })),
    { key: TOTAL, label: 'Total' },
  ];

  const merge = (b: ReportRow, a: ReportRow): ReportRow | null => {
    const cells: Record<string, CellValue> = { name: b.cells.name };
    let nonZero = false;
    groupDefs.forEach((g) => {
      const bv = num(b.cells[g.key]);
      const av = num(a.cells[g.key]);
      if (bv !== 0 || av !== 0) nonZero = true;
      cells[`${g.key}__budget`] = bv;
      cells[`${g.key}__actual`] = av;
      cells[`${g.key}__over`] = minus(av, bv);
      cells[`${g.key}__pct`] = percentOfBudget(av, bv);
    });
    const children = (b.children ?? [])
      .map((child, i) => merge(child, a.children![i]))
      .filter((r): r is ReportRow => r !== null);
    const isTopLevel = !b.id.startsWith('account_');
    if (!isTopLevel && !nonZero && children.length === 0) return null;
    return {
      id: b.id,
      rowType: b.rowType,
      cells,
      ...(b.children ? { children } : {}),
    };
  };

  const rows = budget.rows
    .map((row, i) => merge(row, actual.rows[i]))
    .filter((r): r is ReportRow => r !== null);

  const columns: BudgetReportColumn[] = [
    { key: 'name', label: '', type: 'text' },
    ...groupDefs.flatMap((g) => [
      {
        key: `${g.key}__budget`,
        label: 'Budget',
        type: 'money' as const,
        group: g.label,
      },
      {
        key: `${g.key}__actual`,
        label: 'Actual',
        type: 'money' as const,
        group: g.label,
      },
      {
        key: `${g.key}__over`,
        label: 'Over budget',
        type: 'money' as const,
        group: g.label,
      },
      {
        key: `${g.key}__pct`,
        label: '% of budget',
        type: 'number' as const,
        group: g.label,
      },
    ]),
  ];
  return { columns, rows };
};

/** A top-level row's Total cell (e.g. NET_INCOME), 0 when absent. */
export const rowTotal = (rows: ReportRow[], id: string, key = TOTAL): number =>
  num(rows.find((r) => r.id === id)?.cells[key]);

/** Last day of the month of an ISO date, e.g. 2028-02-10 -> 2028-02-29. */
const monthEnd = (iso: string): string => {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${iso.slice(0, 7)}-${String(last).padStart(2, '0')}`;
};

/**
 * The period a budget report covers. Budget amounts are monthly, so a range
 * that starts or ends mid-month is widened to whole months (the Actual column
 * then covers the same months as the Budget column), then clamped to the
 * budget's fiscal year. The report echoes the range it used. A range with no
 * month inside the fiscal year (or one that runs backwards) is rejected.
 */
export const budgetReportRange = (
  budgetFrom: string,
  budgetTo: string,
  fromDate?: string,
  toDate?: string,
): { from: string; to: string } => {
  const from = fromDate ? `${fromDate.slice(0, 7)}-01` : budgetFrom;
  const to = toDate ? monthEnd(toDate.slice(0, 10)) : budgetTo;
  const range = {
    from: from > budgetFrom ? from : budgetFrom,
    to: to < budgetTo ? to : budgetTo,
  };
  if (range.from > range.to) {
    throw new ServiceError(
      BUDGET_ERRORS.BUDGET_REPORT_RANGE_INVALID,
      `The report range must overlap the budget's fiscal year (${budgetFrom} to ${budgetTo}) and end after it starts.`,
    );
  }
  return range;
};
