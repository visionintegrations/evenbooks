/**
 * MOCK DATA. Budgets for demo sessions (M7.4c): an in-memory sample budget on invented accounts, the grid with
 * the same split rule as the engine (monthly lines; a quarter/year amount split evenly, remainder in the last
 * month), and the Budget Overview / Budget vs. Actuals reports built from it with invented actuals.
 */
import type { DataSource } from '@/data/source';
import type {
  Budget,
  BudgetGrid,
  BudgetGridAccount,
  BudgetInterval,
  BudgetPeriod,
  BudgetSection,
  BudgetSubdivideBy,
} from '@/data/types';
import type { ReportParams } from '@/data/engine/reports';
import type { CellValue, ReportColumn, ReportRow, ReportTable } from '@/features/reports/report-model';
import { splitEvenly } from '@/features/budgets/budget-grid';
import { todayIso } from '@/lib/dates';
import type { Cents } from '@/lib/money';

const latency = <T>(value: T, ms = 80): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

type Account = Omit<BudgetGridAccount, 'cells' | 'total'> & { actual: Cents };

/** Invented P&L accounts; `actual` is the sample monthly actual amount. */
const ACCOUNTS: Account[] = [
  ['b-inc-1', 'Design fees', 'income', 820000],
  ['b-inc-2', 'Workshop sales', 'income', 245000],
  ['b-cogs-1', 'Printing and materials', 'cost_of_goods_sold', 131000],
  ['b-exp-1', 'Studio rent', 'expenses', 210000],
  ['b-exp-2', 'Software subscriptions', 'expenses', 38500],
  ['b-exp-3', 'Travel', 'expenses', 52000],
  ['b-oi-1', 'Interest earned', 'other_income', 4200],
  ['b-oe-1', 'Equipment depreciation', 'other_expenses', 27500],
].map(([id, name, section, actual]) => ({
  id: id as string,
  name: name as string,
  code: null,
  accountType: section as string,
  section: section as BudgetSection,
  parentAccountId: null,
  actual: actual as number,
}));

const SUBDIVISIONS: Record<Exclude<BudgetSubdivideBy, 'none'>, { id: string; name: string }[]> = {
  class: [
    { id: 'c1', name: 'Retail' },
    { id: 'c2', name: 'Wholesale' },
  ],
  location: [
    { id: 'l1', name: 'Downtown studio' },
    { id: 'l2', name: 'Harbor studio' },
  ],
  customer: [
    { id: 'k1', name: 'Maple Row Cafe' },
    { id: 'k2', name: 'Tidewater Bikes' },
  ],
};

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const monthsOf = (fy: number) => MONTH.map((_, i) => `${fy}-${pad(i + 1)}-01`);
const monthLabel = (m: string) => `${MONTH[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** Sample company fiscal year = calendar year. */
function periodsOf(fy: number, interval: BudgetInterval): BudgetPeriod[] {
  const months = monthsOf(fy);
  if (interval === 'month') return months.map((m) => ({ key: m, label: monthLabel(m), months: [m] }));
  if (interval === 'quarter')
    return [0, 1, 2, 3].map((q) => ({
      key: months[q * 3]!,
      label: `Q${q + 1} ${fy}`,
      months: months.slice(q * 3, q * 3 + 3),
    }));
  return [{ key: months[0]!, label: `FY${fy}`, months }];
}

const subsOf = (b: Budget) => (b.subdivideBy === 'none' ? [] : SUBDIVISIONS[b.subdivideBy]);

let budgets: Budget[] = [];
/** `${budgetId}|${subdivisionId}|${accountId}|${month}` → cents (monthly lines). */
let lines = new Map<string, Cents>();
let seq = 1;

const lineKey = (budgetId: string, sub: string | null, accountId: string, month: string) =>
  `${budgetId}|${sub ?? ''}|${accountId}|${month}`;

function makeBudget(
  name: string,
  fiscalYear: number,
  interval: BudgetInterval,
  subdivideBy: BudgetSubdivideBy,
): Budget {
  return {
    id: `bud${seq++}`,
    name,
    fiscalYear,
    interval,
    subdivideBy,
    fromDate: `${fiscalYear}-01-01`,
    toDate: `${fiscalYear}-12-31`,
    hasLines: false,
    createdAt: `${todayIso()}T09:00:00.000Z`,
  };
}

function seed(): void {
  budgets = [];
  lines = new Map();
  seq = 1;
  const fy = Number(todayIso().slice(0, 4));
  const b = makeBudget(`FY${fy} operating budget (sample)`, fy, 'month', 'none');
  budgets.push(b);
  for (const a of ACCOUNTS)
    for (const m of monthsOf(fy)) lines.set(lineKey(b.id, null, a.id, m), Math.round(a.actual / 1000) * 1000);
  b.hasLines = true;
}
seed();

export function resetBudgetsMock(): void {
  seed();
}

function find(id: string): Budget {
  const b = budgets.find((x) => x.id === id);
  if (!b) throw new Error('This budget no longer exists.');
  return b;
}

const lineSum = (b: Budget, sub: string | null | undefined, accountId: string, months: string[]) => {
  const subs = sub === undefined ? (subsOf(b).length ? subsOf(b).map((s) => s.id) : [null]) : [sub];
  let total = 0;
  for (const s of subs) for (const m of months) total += lines.get(lineKey(b.id, s, accountId, m)) ?? 0;
  return total;
};

function gridOf(b: Budget, subdivisionId: string | null | undefined): BudgetGrid {
  const subs = subsOf(b);
  const sub = subs.length ? (subs.find((s) => s.id === subdivisionId)?.id ?? subs[0]!.id) : null;
  const periods = periodsOf(b.fiscalYear, b.interval);
  return {
    budget: { ...b },
    subdivisionId: sub,
    subdivisions: subs,
    periods,
    accounts: ACCOUNTS.map(({ actual: _a, ...a }) => {
      const cells = Object.fromEntries(periods.map((p) => [p.key, lineSum(b, sub, a.id, p.months)]));
      return { ...a, cells, total: Object.values(cells).reduce((s, x) => s + x, 0) };
    }),
  };
}

/** Invented actual for a month: the account's sample amount, nothing after the current month. */
function actualFor(a: Account, month: string, sub: { index: number; count: number } | null): Cents {
  if (month.slice(0, 7) > todayIso().slice(0, 7)) return 0;
  const monthly = a.actual + (Number(month.slice(5, 7)) % 3) * 1500;
  if (!sub || sub.count < 2) return monthly;
  const first = Math.floor(monthly / 3);
  return sub.index === 0 ? first : monthly - first;
}

interface Group {
  key: string;
  label: string;
  months: string[];
  sub?: string;
}

const units = (cents: Cents) => cents / 100;

/** The two budget reports from the in-memory budget (same row structure as the engine's). */
export function budgetReport(key: string, title: string, p: ReportParams): ReportTable {
  const bva = key === 'budget-vs-actuals';
  const b = budgets.find((x) => x.id === p.budgetId);
  if (!b) {
    return {
      title,
      sample: true,
      columns: [{ key: 'name', label: '', type: 'text' }],
      rows: [],
      notice: 'Choose a budget to run this report.',
    };
  }
  const from = p.from || b.fromDate;
  const to = p.to || b.toDate;
  const inRange = (m: string) => m >= from.slice(0, 7) + '-01' && m <= to;
  const all = monthsOf(b.fiscalYear).filter(inRange);
  const subs = subsOf(b);
  let groups: Group[] = [];
  if (p.columns === 'months') groups = all.map((m) => ({ key: m, label: monthLabel(m), months: [m] }));
  else if (p.columns === 'quarters')
    groups = periodsOf(b.fiscalYear, 'quarter')
      .map((q) => ({ key: q.key, label: q.label, months: q.months.filter(inRange) }))
      .filter((g) => g.months.length);
  else if (p.columns === 'subdivision' && subs.length)
    groups = subs.map((s) => ({ key: s.id, label: s.name, months: all, sub: s.id }));
  groups.push({ key: 'total', label: 'Total', months: all });

  const columns: ReportColumn[] = [{ key: 'name', label: '', type: 'text' }];
  for (const g of groups) {
    if (!bva) columns.push({ key: g.key, label: g.label, type: 'money' });
    else
      columns.push(
        { key: `${g.key}_budget`, label: 'Budget', type: 'money', group: g.label },
        { key: `${g.key}_actual`, label: 'Actual', type: 'money', group: g.label },
        { key: `${g.key}_over`, label: 'Over budget', type: 'money', group: g.label },
        { key: `${g.key}_pct`, label: '% of budget', type: 'number', group: g.label },
      );
  }

  /** Budget and actual cents per group for one account. */
  const amounts = (a: Account) =>
    groups.map((g) => {
      const subIndex = g.sub ? subs.findIndex((s) => s.id === g.sub) : -1;
      return {
        budget: lineSum(b, g.sub, a.id, g.months),
        actual: g.months.reduce(
          (s, m) => s + actualFor(a, m, subIndex >= 0 ? { index: subIndex, count: subs.length } : null),
          0,
        ),
      };
    });
  type Amounts = { budget: Cents; actual: Cents }[];
  const cellsOf = (name: string, v: Amounts): Record<string, CellValue> => {
    const cells: Record<string, CellValue> = { name };
    groups.forEach((g, i) => {
      const { budget, actual } = v[i] ?? { budget: 0, actual: 0 };
      if (!bva) cells[g.key] = units(budget);
      else {
        cells[`${g.key}_budget`] = units(budget);
        cells[`${g.key}_actual`] = units(actual);
        cells[`${g.key}_over`] = units(actual - budget);
        cells[`${g.key}_pct`] = budget ? Math.round((actual / budget) * 10000) / 100 : null;
      }
    });
    return cells;
  };
  const add = (x: Amounts, y: Amounts, sign = 1): Amounts =>
    x.map((v, i) => ({
      budget: v.budget + sign * (y[i]?.budget ?? 0),
      actual: v.actual + sign * (y[i]?.actual ?? 0),
    }));
  const zero: Amounts = groups.map(() => ({ budget: 0, actual: 0 }));
  const sums = {} as Record<BudgetSection, Amounts>;
  const section = (sec: BudgetSection, label: string): ReportRow => {
    const accts = ACCOUNTS.filter((a) => a.section === sec);
    let sum = zero;
    const children: ReportRow[] = accts.map((a) => {
      const v = amounts(a);
      sum = add(sum, v);
      return { id: a.id, kind: 'data', cells: cellsOf(a.name, v) };
    });
    sums[sec] = sum;
    children.push({ id: `${sec}:total`, kind: 'total', cells: cellsOf(`Total ${label}`, sum) });
    return { id: sec, kind: 'section', cells: { name: label }, children };
  };
  const rows: ReportRow[] = [
    section('income', 'Income'),
    section('cost_of_goods_sold', 'Cost of Goods Sold'),
  ];
  const gross = add(sums.income, sums.cost_of_goods_sold, -1);
  rows.push({ id: 'gross', kind: 'total', cells: cellsOf('Gross Profit', gross) });
  rows.push(section('expenses', 'Expenses'));
  const operating = add(gross, sums.expenses, -1);
  rows.push({ id: 'operating', kind: 'total', cells: cellsOf('Net Operating Income', operating) });
  rows.push(section('other_income', 'Other Income'), section('other_expenses', 'Other Expenses'));
  const otherNet = add(sums.other_income, sums.other_expenses, -1);
  rows.push({ id: 'net-other', kind: 'total', cells: cellsOf('Net Other Income', otherNet) });
  rows.push({ id: 'net', kind: 'grand_total', cells: cellsOf('Net Income', add(operating, otherNet)) });
  return { title, sample: true, columns, rows };
}

export const budgetsMock: Pick<
  DataSource,
  | 'budgets'
  | 'budget'
  | 'createBudget'
  | 'updateBudget'
  | 'deleteBudget'
  | 'copyBudget'
  | 'budgetGrid'
  | 'saveBudgetGrid'
> = {
  budgets: () => latency(budgets),
  budget: async (id) => latency(find(id)),
  createBudget: async (input) => {
    if (budgets.some((b) => b.name.toLowerCase() === input.name.trim().toLowerCase()))
      throw new Error('A budget with this name already exists.');
    const b = makeBudget(input.name.trim(), input.fiscalYear, input.interval, input.subdivideBy);
    budgets = [...budgets, b];
    if (input.prefillYear !== null) {
      const subs = subsOf(b);
      monthsOf(b.fiscalYear).forEach((m, i) => {
        const source = `${input.prefillYear}-${pad(i + 1)}-01`;
        for (const a of ACCOUNTS) {
          if (subs.length)
            subs.forEach((s, si) =>
              lines.set(
                lineKey(b.id, s.id, a.id, m),
                actualFor(a, source, { index: si, count: subs.length }),
              ),
            );
          else lines.set(lineKey(b.id, null, a.id, m), actualFor(a, source, null));
        }
      });
      b.hasLines = true;
    }
    return latency(b);
  },
  updateBudget: async (id, patch) => {
    const b = find(id);
    if (patch.subdivideBy !== undefined && patch.subdivideBy !== b.subdivideBy && b.hasLines)
      throw new Error('Subdivide by can’t change once the budget has amounts.');
    if (patch.name !== undefined) b.name = patch.name.trim();
    if (patch.interval !== undefined) b.interval = patch.interval;
    if (patch.subdivideBy !== undefined) b.subdivideBy = patch.subdivideBy;
    return latency(b);
  },
  deleteBudget: async (id) => {
    find(id);
    budgets = budgets.filter((b) => b.id !== id);
    for (const k of [...lines.keys()]) if (k.startsWith(`${id}|`)) lines.delete(k);
    return latency(undefined);
  },
  copyBudget: async (id, input) => {
    const src = find(id);
    const fy = input.fiscalYear ?? src.fiscalYear;
    const b = makeBudget(input.name.trim(), fy, src.interval, src.subdivideBy);
    budgets = [...budgets, b];
    for (const [k, v] of lines) {
      const [bid, sub, acct, month] = k.split('|');
      if (bid !== id || !month || !acct) continue;
      const shifted = `${fy + Number(month.slice(0, 4)) - src.fiscalYear}${month.slice(4)}`;
      lines.set(lineKey(b.id, sub || null, acct, shifted), v);
    }
    b.hasLines = src.hasLines;
    return latency(b);
  },
  budgetGrid: async (id, subdivisionId) => latency(gridOf(find(id), subdivisionId)),
  saveBudgetGrid: async (id, subdivisionId, cells) => {
    const b = find(id);
    const grid = gridOf(b, subdivisionId);
    const sub = grid.subdivisionId;
    for (const c of cells) {
      const period = grid.periods.find((p) => p.key === c.period);
      if (!period) throw new Error(`No budget period starts on ${c.period}.`);
      const parts = splitEvenly(c.amount, period.months.length);
      period.months.forEach((m, i) => lines.set(lineKey(b.id, sub, c.accountId, m), parts[i] ?? 0));
    }
    if (cells.some((c) => c.amount !== 0)) b.hasLines = true;
    return latency(gridOf(b, sub));
  },
};
