/**
 * Budgets list and Add budget rules (M7.4c): permissions, row actions, list rows, fiscal-year choices and the
 * form → engine input mapping. Pure, tested in `budget-logic.test.ts`.
 */
import type { Can } from '@/lib/permissions';
import { formatMoney } from '@/lib/money';
import { MONTHS } from '@/lib/fiscal-year';
import type { Budget, BudgetInput, BudgetInterval, BudgetSubdivideBy } from '@/data/types';
import { INTERVAL_LABELS, SUBDIVIDE_LABELS } from './budget-grid';

export interface BudgetAbilities {
  view: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
}

/** The engine guards every budget endpoint with the Budget subject (View / Create / Edit / Delete). */
export function budgetAbilities(can: Can): BudgetAbilities {
  return {
    view: can('Budget', 'View'),
    create: can('Budget', 'Create'),
    edit: can('Budget', 'Edit'),
    delete: can('Budget', 'Delete'),
  };
}

/**
 * Add budget choices the engine gates beyond the Budget subject: pre-filling reads P&L actuals
 * (Profit and Loss report ability) and a customer subdivision lists customers (Customer View).
 */
export interface BudgetFormAbilities {
  prefill: boolean;
  byCustomer: boolean;
}

export function budgetFormAbilities(can: Can): BudgetFormAbilities {
  return { prefill: can('Report', 'read-profit-loss'), byCustomer: can('Customer', 'View') };
}

export type BudgetRowAction = 'edit' | 'copy' | 'overview' | 'bva' | 'delete';

export const ROW_ACTION_LABELS: Record<BudgetRowAction, string> = {
  edit: 'Edit',
  copy: 'Copy',
  overview: 'Run budget overview',
  bva: 'Run budget vs. actuals',
  delete: 'Delete',
};

/** Row actions the role allows, in menu order. Copy creates a budget, so it needs Create. */
export function rowActions(a: BudgetAbilities): BudgetRowAction[] {
  const out: BudgetRowAction[] = [];
  if (a.edit) out.push('edit');
  // The engine's copy route needs View as well as Create.
  if (a.create && a.view) out.push('copy');
  if (a.view) out.push('overview', 'bva');
  if (a.delete) out.push('delete');
  return out;
}

const MONTH_ABBR = MONTHS.map((m) => m.slice(0, 3));

/** "Jan 2026 - Dec 2026" from ISO dates. */
export function rangeLabel(from: string, to: string): string {
  const part = (iso: string) => {
    const m = /^(\d{4})-(\d{2})/.exec(iso);
    return m ? `${MONTH_ABBR[Number(m[2]) - 1] ?? ''} ${m[1]}` : iso;
  };
  return `${part(from)} - ${part(to)}`;
}

/** "FY2026 (Jan 2026 - Dec 2026)" for a fiscal year starting in `startMonth` (1-12) of `year`. */
export function fiscalYearLabel(year: number, startMonth: number): string {
  const sm = startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  const endMonth = sm === 1 ? 12 : sm - 1;
  const endYear = sm === 1 ? year : year + 1;
  return `FY${year} (${MONTH_ABBR[sm - 1]} ${year} - ${MONTH_ABBR[endMonth - 1]} ${endYear})`;
}

/** Fiscal years offered: the current one ±2. */
export function fiscalYearOptions(currentFiscalYear: number): number[] {
  return [-2, -1, 0, 1, 2].map((d) => currentFiscalYear + d);
}

/** The calendar year in which the fiscal year containing `thisFiscalYearFrom` starts. */
export function currentFiscalYear(thisFiscalYearFrom: string | undefined, today: string): number {
  const iso = thisFiscalYearFrom ?? today;
  return Number(iso.slice(0, 4));
}

export interface BudgetListRow {
  id: string;
  name: string;
  fiscalYear: string;
  interval: string;
  subdividedBy: string;
  created: string;
}

export function listRow(b: Budget): BudgetListRow {
  return {
    id: b.id,
    name: b.name,
    fiscalYear: `FY${b.fiscalYear} (${rangeLabel(b.fromDate, b.toDate)})`,
    interval: INTERVAL_LABELS[b.interval] ?? b.interval,
    subdividedBy: b.subdivideBy === 'none' ? '' : (SUBDIVIDE_LABELS[b.subdivideBy] ?? b.subdivideBy),
    created: b.createdAt ? b.createdAt.slice(0, 10) : '',
  };
}

export interface BudgetForm {
  name: string;
  fiscalYear: number;
  interval: BudgetInterval;
  prefill: 'none' | 'actuals';
  prefillYear: number;
  subdivideBy: BudgetSubdivideBy;
}

export function blankBudgetForm(currentFy: number): BudgetForm {
  return {
    name: '',
    fiscalYear: currentFy,
    interval: 'month',
    prefill: 'none',
    prefillYear: currentFy - 1,
    subdivideBy: 'none',
  };
}

/** Field errors of the Add budget form; empty when it can be saved. */
export function validateBudgetForm(f: BudgetForm): Partial<Record<keyof BudgetForm, string>> {
  const errors: Partial<Record<keyof BudgetForm, string>> = {};
  if (!f.name.trim()) errors.name = 'Give the budget a name.';
  else if (f.name.trim().length > 255) errors.name = 'Use 255 characters or fewer.';
  return errors;
}

export function toBudgetInput(f: BudgetForm): BudgetInput {
  return {
    name: f.name.trim(),
    fiscalYear: f.fiscalYear,
    interval: f.interval,
    subdivideBy: f.subdivideBy,
    prefillYear: f.prefill === 'actuals' ? f.prefillYear : null,
  };
}

/** Name offered when copying a budget. */
export const copyName = (name: string): string => `${name} (copy)`;

/** After Add budget: a short note when a subdivided pre-fill had to leave out actuals with no subdivision. */
export function prefillNote(b: Budget): string | null {
  if (!b.prefillUnassigned || b.subdivideBy === 'none') return null;
  const what = SUBDIVIDE_LABELS[b.subdivideBy].toLowerCase();
  return `Pre-filled actuals of ${formatMoney(b.prefillUnassigned)} had no ${what}, so they were not added to this budget.`;
}
