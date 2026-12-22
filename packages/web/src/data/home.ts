/**
 * Home (dashboard) data. Signed-in sessions build every figure from existing engine reads (P&L report, bank-feed
 * accounts, invoices, bills, payments); demo sessions read the sample fixtures. Each card is its own `Section`, so
 * a missing permission hides that card and a failed read shows a plain message on that card only.
 * Money is integer cents; the engine's report cells are parsed from text with `parseMoney`, never floats.
 */
import { queryOptions } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { addDays, daysBetween, fromIso, toIso, todayIso } from '@/lib/dates';
import { homeCents } from '@/lib/fx';
import { parseMoney, type Cents } from '@/lib/money';
import { periodRange, previousPeriod } from '@/features/reports/periods';
import type { ReportRow, ReportTable } from '@/features/reports/report-model';
import { runReport } from './engine/reports';
import { listInvoices, listPayments } from './engine/invoices';
import { listBills } from './engine/purchases';
import { engineBanking } from './banking/engine';
import { isSampleData } from './source';
import type { BillSummary, InvoiceSummary, PaymentSummary } from './types';

export type Section<T> =
  { status: 'ok'; data: T } | { status: 'denied' } | { status: 'error'; message: string };

export interface HomeBankAccount {
  id: string;
  name: string;
  /** Last statement balance; null when none was imported. */
  bankBalance: Cents | null;
  booksBalance: Cents;
  toReview: number;
  /** Date text of the last import, '' when none. */
  updated: string;
}
/** The periods a dashboard tile can show. `preset` is the report period it maps to; running periods stop today. */
export const HOME_PERIODS = [
  { value: 'this_month', label: 'This month', preset: 'this_month_td', months: 1 },
  { value: 'last_month', label: 'Last month', preset: 'last_month', months: 1 },
  { value: 'last_30_days', label: 'Last 30 days', preset: 'last_30_days', months: 0 },
  { value: 'this_quarter', label: 'This quarter', preset: 'this_quarter_td', months: 3 },
  { value: 'this_year', label: 'This year', preset: 'this_year_td', months: 12 },
] as const;
export type HomePeriod = (typeof HOME_PERIODS)[number]['value'];

export const COMPARED_WITH: Record<HomePeriod, string> = {
  this_month: 'same period last month',
  last_month: 'the month before',
  last_30_days: 'the previous 30 days',
  this_quarter: 'same period last quarter',
  this_year: 'same period last year',
};

export interface PeriodFigures {
  income: Cents;
  cogs: Cents;
  expenses: Cents;
  otherIncome: Cents;
  otherExpenses: Cents;
  netIncome: Cents;
  /** The equivalent previous period; null when it could not be read. */
  prior: { income: Cents; expenses: Cents; netIncome: Cents } | null;
  expenseLines: { name: string; amount: Cents }[];
}
export interface HomeInvoices {
  unpaidOverdue: Cents;
  unpaidNotDue: Cents;
  overdueCount: number;
  openCount: number;
  /** Null when the payments could not be read. */
  paidLast30: Cents | null;
}
export interface AgingRow {
  bucket: string;
  amount: Cents;
}
export interface HomeData {
  bank: Section<HomeBankAccount[]>;
  invoices: Section<HomeInvoices>;
  sales: Section<{ month: string; amount: Cents }[]>;
  ar: Section<AgingRow[]>;
  ap: Section<AgingRow[]>;
  /** Bank-feed lines waiting for review, all accounts; null when unknown. */
  toReview: number | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export async function section<T>(read: () => Promise<T>): Promise<Section<T>> {
  try {
    return { status: 'ok', data: await read() };
  } catch (e) {
    // A suspended company is a 403 too, but not a missing permission: say what it is.
    if (e instanceof ApiError && e.status === 403 && !e.codes.includes('COMPANY_SUSPENDED'))
      return { status: 'denied' };
    return { status: 'error', message: e instanceof Error ? e.message : 'Could not load this.' };
  }
}

// --- P&L report parsing ------------------------------------------------------------------------------------

const centsOf = (v: unknown): Cents => {
  if (v === null || v === undefined || v === '') return 0;
  return parseMoney(String(v)) ?? 0;
};

const labelOf = (r: ReportRow) => String(r.cells.c0 ?? '').trim();

/**
 * The money cells of a row with everything under it, in column order: its "Total ..." child, else the row
 * itself. A parent account's own row holds only what was posted to the parent.
 */
function moneyCells(row: ReportRow, keys: string[]): Cents[] {
  const total = row.children?.find((c) => c.kind === 'total');
  const empty = (r: ReportRow) => keys.every((k) => r.cells[k] === null || r.cells[k] === '');
  const src = total && !empty(total) ? total : row;
  return keys.map((k) => centsOf(src.cells[k]));
}

function findRow(rows: ReportRow[], id: string, label: RegExp): ReportRow | undefined {
  return rows.find((r) => r.id.toUpperCase() === id) ?? rows.find((r) => label.test(labelOf(r)));
}

export interface PnlFigures {
  income: Cents[];
  cogs: Cents[];
  expenses: Cents[];
  otherIncome: Cents[];
  otherExpenses: Cents[];
  net: Cents[];
  /** Top-level expense accounts with their amounts in the first money column. */
  expenseLines: { name: string; amount: Cents }[];
}

/** Reads income, cost of goods sold, expenses, other income/expense and net income per money column (and the expense accounts) from a P&L table. */
export function parsePnl(table: ReportTable): PnlFigures {
  const keys = table.columns.filter((c) => c.type === 'money' && !/total/i.test(c.label)).map((c) => c.key);
  const all = table.columns.filter((c) => c.type === 'money').map((c) => c.key);
  const cols = keys.length ? keys : all;
  const income = findRow(table.rows, 'INCOME', /^(total )?income$/i);
  const expenses = findRow(table.rows, 'EXPENSES', /^(total )?expenses$/i);
  const net = findRow(table.rows, 'NET_INCOME', /^net (income|profit)$/i);
  const zero = cols.map(() => 0);
  const amounts = (r: ReportRow | undefined) => (r ? moneyCells(r, cols) : zero);
  const inc = amounts(income);
  const exp = amounts(expenses);
  const cosC = amounts(findRow(table.rows, 'COST_OF_SALES', /^(total )?cost of (sales|goods sold)$/i));
  const otherInc = amounts(findRow(table.rows, 'OTHER_INCOME', /^(total )?other income$/i));
  const otherExp = amounts(findRow(table.rows, 'OTHER_EXPENSES', /^(total )?other expenses?$/i));
  const netC = net
    ? moneyCells(net, cols)
    : inc.map((v, i) => v - cosC[i]! - exp[i]! + otherInc[i]! - otherExp[i]!);
  const first = cols[0];
  const expenseLines = (expenses?.children ?? [])
    .filter((c) => c.kind !== 'total' && first !== undefined)
    .map((c) => ({ name: labelOf(c), amount: moneyCells(c, [first!])[0] ?? 0 }))
    .filter((l) => l.amount !== 0)
    .sort((a, b) => b.amount - a.amount);
  return {
    income: inc,
    cogs: cosC,
    expenses: exp,
    otherIncome: otherInc,
    otherExpenses: otherExp,
    net: netC,
    expenseLines,
  };
}

/** The six biggest expense accounts; the rest roll into "Other". */
export function topExpenses(lines: { name: string; amount: Cents }[], keep = 5) {
  const head = lines.slice(0, keep);
  const rest = lines.slice(keep).reduce((s, l) => s + l.amount, 0);
  return rest ? [...head, { name: 'Other', amount: rest }] : head;
}

// --- Documents ---------------------------------------------------------------------------------------------

/** A document's amount in the home currency (foreign amounts at the document's rate). */
function toHome(amount: Cents, currency?: string, rate?: string): Cents {
  if (!currency || !rate) return amount;
  return homeCents(amount, rate) ?? amount;
}

export const AGING_BUCKETS = ['Current', '1–30', '31–60', '61–90', '91 and over'] as const;

export function agingBuckets(items: { due: string; amount: Cents }[], today: string): AgingRow[] {
  const sums = AGING_BUCKETS.map(() => 0);
  for (const i of items) {
    const late = daysBetween(i.due, today);
    const idx = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
    sums[idx]! += i.amount;
  }
  return AGING_BUCKETS.map((bucket, i) => ({ bucket, amount: sums[i]! }));
}

export function invoiceFigures(
  invoices: InvoiceSummary[],
  payments: PaymentSummary[] | null,
  today: string,
): { widget: HomeInvoices; ar: AgingRow[] } {
  const open = invoices
    .filter((i) => i.delivered && i.balance > 0)
    .map((i) => ({
      due: i.dueDate || i.invoiceDate,
      amount: toHome(i.balance, i.currency, i.exchangeRate),
    }));
  const overdue = open.filter((i) => daysBetween(i.due, today) > 0);
  const since = addDays(today, -30);
  const paid = payments
    ? payments
        .filter((p) => p.paymentDate >= since && p.paymentDate <= today)
        .reduce((s, p) => s + toHome(p.amount, p.currency, p.exchangeRate), 0)
    : null;
  const sum = (l: { amount: Cents }[]) => l.reduce((s, i) => s + i.amount, 0);
  return {
    widget: {
      unpaidOverdue: sum(overdue),
      unpaidNotDue: sum(open) - sum(overdue),
      overdueCount: overdue.length,
      openCount: open.length,
      paidLast30: paid,
    },
    ar: agingBuckets(open, today),
  };
}

export function billAging(bills: BillSummary[], today: string): AgingRow[] {
  return agingBuckets(
    bills
      .filter((b) => b.open && b.balance > 0)
      .map((b) => ({ due: b.dueDate || b.billDate, amount: toHome(b.balance, b.currency, b.exchangeRate) })),
    today,
  );
}

/** Accounts with nothing in them (no balance, nothing to review) go last; the order is otherwise kept. */
export function sortAccounts(accounts: HomeBankAccount[]): HomeBankAccount[] {
  const empty = (a: HomeBankAccount) => !a.booksBalance && !a.bankBalance && !a.toReview;
  return [...accounts].sort((a, b) => Number(empty(a)) - Number(empty(b)));
}

// --- Tile periods ------------------------------------------------------------------------------------------

/** The same day `months` earlier; a month end stays a month end, and a day the month lacks becomes its last. */
function monthsBack(iso: string, months: number): string {
  const d = fromIso(iso);
  const lastDay = (x: Date) => new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
  const target = new Date(d.getFullYear(), d.getMonth() - months, 1);
  const last = lastDay(target);
  target.setDate(d.getDate() === lastDay(d) ? last : Math.min(d.getDate(), last));
  return toIso(target);
}

/** The dates a tile period covers and the equivalent period just before it. */
export function homeRanges(period: HomePeriod, today: string) {
  const p = HOME_PERIODS.find((x) => x.value === period)!;
  // Calendar presets only, so the fiscal start month does not matter here.
  const current = periodRange(p.preset, today, 1)!;
  const previous = p.months
    ? { from: monthsBack(current.from, p.months), to: monthsBack(current.to, p.months) }
    : previousPeriod(current.from, current.to);
  return { current, previous };
}

const readPnl = (range: { from: string; to: string }) =>
  runReport('profit-and-loss', 'Profit and Loss', { ...range, basis: 'accrual' }).then(parsePnl);

async function enginePeriod(period: HomePeriod, today: string): Promise<Section<PeriodFigures>> {
  const { current, previous } = homeRanges(period, today);
  const [now, before] = await Promise.all([
    section(() => readPnl(current)),
    section(() => readPnl(previous)),
  ]);
  if (now.status !== 'ok') return now;
  const n = now.data;
  return {
    status: 'ok',
    data: {
      income: n.income[0] ?? 0,
      cogs: n.cogs[0] ?? 0,
      expenses: n.expenses[0] ?? 0,
      otherIncome: n.otherIncome[0] ?? 0,
      otherExpenses: n.otherExpenses[0] ?? 0,
      netIncome: n.net[0] ?? 0,
      // A comparison that could not be read is left out, never shown as zero.
      prior:
        before.status === 'ok'
          ? {
              income: before.data.income[0] ?? 0,
              expenses: before.data.expenses[0] ?? 0,
              netIncome: before.data.net[0] ?? 0,
            }
          : null,
      expenseLines: topExpenses(n.expenseLines),
    },
  };
}

const SAMPLE_COGS = 'Cost of goods sold';

/** Sample figures for a period: whole months of the sample sales, costs in proportion to this month's. */
async function samplePeriod(period: HomePeriod): Promise<Section<PeriodFigures>> {
  const { mockApi } = await import('@/mocks/api');
  const d = await mockApi.dashboard();
  const sales = d.sales.map((s) => s.amount);
  const sum = (from: number, to?: number) => sales.slice(from, to).reduce((t, v) => t + v, 0);
  const [income, priorIncome]: [number, number | null] = {
    this_month: [sum(-1), sum(-2, -1)],
    last_month: [sum(-2, -1), sum(-3, -2)],
    last_30_days: [sum(-1), sum(-2, -1)],
    this_quarter: [sum(-3), sum(-6, -3)],
    this_year: [sum(0), null],
  }[period] as [number, number | null];
  const scale = (cents: number, to: number) => Math.round((cents * to) / d.pnl.income);
  const lines = d.expenses
    .filter((e) => e.name !== SAMPLE_COGS)
    .map((e) => ({ name: e.name, amount: scale(e.amount, income) }));
  const cogsNow = d.expenses.find((e) => e.name === SAMPLE_COGS)?.amount ?? 0;
  const cogs = scale(cogsNow, income);
  const expenses = lines.reduce((t, l) => t + l.amount, 0);
  const prior =
    priorIncome === null
      ? null
      : {
          income: priorIncome,
          expenses: scale(d.pnl.expenses - cogsNow, priorIncome),
          netIncome: period === 'this_month' ? d.pnl.priorNetIncome : scale(d.pnl.netIncome, priorIncome),
        };
  return {
    status: 'ok',
    data: {
      income,
      cogs,
      expenses,
      otherIncome: 0,
      otherExpenses: 0,
      netIncome: income - cogs - expenses,
      prior,
      expenseLines: lines,
    },
  };
}

export const loadHomePeriod = (period: HomePeriod, today = todayIso()): Promise<Section<PeriodFigures>> =>
  isSampleData() ? samplePeriod(period) : enginePeriod(period, today);

/** One period's profit and loss. Tiles showing the same period share the read; other tiles are not refetched. */
export const homePeriodQ = (period: HomePeriod) =>
  queryOptions({ queryKey: ['dashboard', 'period', period], queryFn: () => loadHomePeriod(period) });

// --- Assembly ----------------------------------------------------------------------------------------------

function yearAgoStart(today: string): string {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const d = new Date(y, m - 1 - 11, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/** Month labels for the last `n` months ending at the month of `today`. */
export function monthLabels(today: string, n: number): string[] {
  const m0 = Number(today.slice(5, 7)) - 1;
  return Array.from({ length: n }, (_, i) => MONTHS[(((m0 - (n - 1 - i)) % 12) + 12) % 12]!);
}

export async function engineHome(): Promise<HomeData> {
  const today = todayIso();
  const [monthly, banks, invoices, payments, bills] = await Promise.all([
    section(() =>
      runReport('profit-and-loss', 'Profit and Loss', {
        from: yearAgoStart(today),
        to: today,
        basis: 'accrual',
        columns: 'months',
      }).then(parsePnl),
    ),
    section(() => engineBanking.accounts()),
    section(() => listInvoices({ all: true })),
    section(() => listPayments({ all: true })),
    section(() => listBills({ all: true })),
  ]);

  const fail = (s: Section<unknown>): Section<never> =>
    s.status === 'ok' ? { status: 'error', message: '' } : s;

  let inv: Section<HomeInvoices> = fail(invoices);
  let ar: Section<AgingRow[]> = fail(invoices);
  // Payments only feed "paid in the last 30 days"; if they cannot be read that figure is null, never a false zero.
  if (invoices.status === 'ok') {
    const f = invoiceFigures(invoices.data, payments.status === 'ok' ? payments.data : null, today);
    inv = { status: 'ok', data: f.widget };
    ar = { status: 'ok', data: f.ar };
  }
  return {
    bank:
      banks.status === 'ok'
        ? {
            status: 'ok',
            data: sortAccounts(
              banks.data.map((a) => ({
                id: a.id,
                name: a.name,
                bankBalance: a.bankBalance,
                booksBalance: a.booksBalance,
                toReview: a.toReview,
                updated: a.lastImportAt ? a.lastImportAt.slice(0, 10) : '',
              })),
            ),
          }
        : fail(banks),
    invoices: inv,
    sales:
      monthly.status === 'ok'
        ? {
            status: 'ok',
            data: (() => {
              const inc = monthly.data.income.slice(-12);
              const labels = monthLabels(today, inc.length);
              return inc.map((amount, i) => ({ month: labels[i]!, amount }));
            })(),
          }
        : fail(monthly),
    ar,
    ap: bills.status === 'ok' ? { status: 'ok', data: billAging(bills.data, today) } : fail(bills),
    toReview: banks.status === 'ok' ? banks.data.reduce((s, a) => s + a.toReview, 0) : null,
  };
}

/** Sample data for demo sessions. */
export async function sampleHome(): Promise<HomeData> {
  const { mockApi } = await import('@/mocks/api');
  const d = await mockApi.dashboard();
  const ok = <T>(data: T): Section<T> => ({ status: 'ok', data });
  return {
    bank: ok(
      sortAccounts(
        d.bankAccounts.map((a) => ({
          id: a.id,
          name: a.name,
          bankBalance: a.bankBalance,
          booksBalance: a.booksBalance,
          toReview: a.toReview,
          updated: a.updated,
        })),
      ),
    ),
    invoices: ok({
      unpaidOverdue: d.invoices.unpaidOverdue,
      unpaidNotDue: d.invoices.unpaidNotDue,
      overdueCount: d.invoices.overdueCount,
      openCount: d.invoices.openCount,
      paidLast30: d.invoices.paidNotDeposited + d.invoices.paidDeposited,
    }),
    sales: ok(d.sales),
    ar: ok(d.arAging),
    ap: ok(d.apAging),
    toReview: d.pnl.toReview,
  };
}

export const loadHome = (): Promise<HomeData> => (isSampleData() ? sampleHome() : engineHome());
