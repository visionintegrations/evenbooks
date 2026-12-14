import { ServiceError } from '@/modules/Items/ServiceError';
import { Milli, ZERO, milliToCents, toMilli } from '../Reports/money';
import { MONTH_NAMES, daysInMonth } from '../YearEnd/FiscalYear';

/**
 * Evenbooks M7.4c: pure budget rules (design m7-item4.md, slice 4c). Money is
 * BigInt thousandths (`Milli`, the DECIMAL(13,3) scale); budget amounts are
 * kept to whole cents.
 */
export const BUDGET_ERRORS = {
  BUDGET_NOT_FOUND: 'BUDGET_NOT_FOUND',
  BUDGET_NAME_REQUIRED: 'BUDGET_NAME_REQUIRED',
  BUDGET_FISCAL_YEAR_INVALID: 'BUDGET_FISCAL_YEAR_INVALID',
  BUDGET_SUBDIVISION_LOCKED: 'BUDGET_SUBDIVISION_LOCKED',
  BUDGET_SUBDIVISION_INVALID: 'BUDGET_SUBDIVISION_INVALID',
  BUDGET_ACCOUNT_NOT_PNL: 'BUDGET_ACCOUNT_NOT_PNL',
  BUDGET_PERIOD_INVALID: 'BUDGET_PERIOD_INVALID',
  BUDGET_CELL_DUPLICATE: 'BUDGET_CELL_DUPLICATE',
  BUDGET_TOO_MANY_CELLS: 'BUDGET_TOO_MANY_CELLS',
  BUDGET_AMOUNT_INVALID: 'BUDGET_AMOUNT_INVALID',
  BUDGET_NOT_EVENBOOKS: 'BUDGET_NOT_EVENBOOKS',
  BUDGET_REPORT_RANGE_INVALID: 'BUDGET_REPORT_RANGE_INVALID',
} as const;

export type BudgetInterval = 'month' | 'quarter' | 'year';
export type BudgetSubdivision = 'none' | 'class' | 'location' | 'customer';

export const BUDGET_INTERVALS: BudgetInterval[] = ['month', 'quarter', 'year'];
export const BUDGET_SUBDIVISIONS: BudgetSubdivision[] = [
  'none',
  'class',
  'location',
  'customer',
];

export const MAX_GRID_CELLS = 5000;
/** DECIMAL(13,3) holds at most 10 integer digits. */
const MAX_ABS_MILLI = 10n ** 13n - 1n;

const fail = (code: keyof typeof BUDGET_ERRORS, message: string): never => {
  throw new ServiceError(BUDGET_ERRORS[code], message);
};

/** Parses an entered amount (number or decimal string) to milli rounded to cents. */
export const parseBudgetAmount = (value: unknown): Milli => {
  let milli: Milli;
  try {
    milli = toMilli(typeof value === 'string' ? value.trim() : value);
  } catch {
    return fail('BUDGET_AMOUNT_INVALID', `Not an amount: ${String(value)}`);
  }
  const cents = milliToCents(milli) * 10n;
  if ((cents < 0n ? -cents : cents) > MAX_ABS_MILLI) {
    fail('BUDGET_AMOUNT_INVALID', `Amount too large: ${String(value)}`);
  }
  return cents;
};

/**
 * Splits `amount` (milli, whole cents) over `months` months: each month gets
 * the amount divided to cents (towards zero) and the last month the remainder,
 * so the parts always add back to the amount.
 */
export const splitEvenly = (amount: Milli, months: number): Milli[] => {
  if (months <= 1) return [amount];
  const cents = amount / 10n;
  const each = cents / BigInt(months); // BigInt division truncates towards zero
  const parts = Array.from({ length: months - 1 }, () => each * 10n);
  parts.push((cents - each * BigInt(months - 1)) * 10n);
  return parts;
};

const pad = (v: number) => String(v).padStart(2, '0');
const isoMonth = (year: number, month: number) => `${year}-${pad(month)}-01`;

/** The first day of the month `count` months after `iso` (YYYY-MM-01). */
export const shiftMonth = (iso: string, count: number): string => {
  const [y, m] = iso.split('-').map(Number);
  const index = y * 12 + (m - 1) + count;
  return isoMonth(Math.floor(index / 12), (index % 12) + 1);
};

/** First and last day of the fiscal year that starts in `startYear`. */
export const fiscalYearRange = (
  startYear: number,
  startMonth: number,
): { from: string; to: string } => {
  const from = isoMonth(startYear, startMonth);
  const last = shiftMonth(from, 11);
  const [ly, lm] = last.split('-').map(Number);
  return { from, to: `${ly}-${pad(lm)}-${pad(daysInMonth(ly, lm))}` };
};

export interface BudgetPeriod {
  /** First month of the period (YYYY-MM-01). */
  key: string;
  label: string;
  months: string[];
}

const shortMonth = (iso: string) => {
  const name = MONTH_NAMES[Number(iso.slice(5, 7)) - 1];
  return name.charAt(0).toUpperCase() + name.slice(1, 3);
};

/** The 12 months of the budget from `fromDate`, grouped by the interval. */
export const budgetPeriods = (
  fromDate: string,
  interval: BudgetInterval,
): BudgetPeriod[] => {
  const start = `${fromDate.slice(0, 7)}-01`;
  const size = interval === 'month' ? 1 : interval === 'quarter' ? 3 : 12;
  const periods: BudgetPeriod[] = [];
  for (let i = 0; i < 12; i += size) {
    const months = Array.from({ length: size }, (_, j) =>
      shiftMonth(start, i + j),
    );
    const first = months[0];
    const last = months[months.length - 1];
    const label =
      size === 1
        ? `${shortMonth(first)} ${first.slice(0, 4)}`
        : first.slice(0, 4) === last.slice(0, 4)
          ? `${shortMonth(first)} - ${shortMonth(last)} ${last.slice(0, 4)}`
          : `${shortMonth(first)} ${first.slice(0, 4)} - ${shortMonth(last)} ${last.slice(0, 4)}`;
    periods.push({ key: first, label, months });
  }
  return periods;
};

export interface GridCellInput {
  accountId: number;
  period: string;
  amount: unknown;
}

export interface MonthlyLine {
  accountId: number;
  month: string;
  amount: Milli;
}

/** Turns period cells into monthly lines (quarter/year amounts split evenly). */
export const cellsToMonthlyLines = (
  cells: GridCellInput[],
  periods: BudgetPeriod[],
): MonthlyLine[] => {
  if (cells.length > MAX_GRID_CELLS) {
    fail('BUDGET_TOO_MANY_CELLS', `At most ${MAX_GRID_CELLS} cells per save.`);
  }
  const byKey = new Map(periods.map((p) => [p.key, p]));
  const seen = new Set<string>();
  const lines: MonthlyLine[] = [];
  cells.forEach((cell) => {
    const key = String(cell.period ?? '').slice(0, 10);
    const period = byKey.get(key);
    if (!period) {
      fail('BUDGET_PERIOD_INVALID', `Not a period of this budget: ${key}`);
    }
    const id = `${cell.accountId}|${key}`;
    if (seen.has(id)) {
      fail('BUDGET_CELL_DUPLICATE', `Cell sent twice: ${id}`);
    }
    seen.add(id);
    const parts = splitEvenly(
      parseBudgetAmount(cell.amount),
      period!.months.length,
    );
    period!.months.forEach((month, i) =>
      lines.push({ accountId: cell.accountId, month, amount: parts[i] }),
    );
  });
  return lines;
};

/** Σ lines per account and month (the upstream `budget_entries` totals, AR5). */
export const rollUpLines = (lines: MonthlyLine[]): MonthlyLine[] => {
  const sums = new Map<string, MonthlyLine>();
  lines.forEach((line) => {
    const key = `${line.accountId}|${line.month}`;
    const current = sums.get(key);
    sums.set(key, {
      accountId: line.accountId,
      month: line.month,
      amount: (current?.amount ?? ZERO) + line.amount,
    });
  });
  return [...sums.values()].sort(
    (a, b) => a.accountId - b.accountId || a.month.localeCompare(b.month),
  );
};

/** The subdivision cannot change once the budget has lines. */
export const assertSubdivisionChange = (
  current: BudgetSubdivision,
  next: BudgetSubdivision | undefined,
  hasLines: boolean,
): void => {
  if (next && next !== current && hasLines) {
    fail(
      'BUDGET_SUBDIVISION_LOCKED',
      'The subdivision cannot change once the budget has amounts.',
    );
  }
};
