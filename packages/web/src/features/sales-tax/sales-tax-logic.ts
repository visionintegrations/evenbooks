/** Sales tax rules for the screens (design/c2-sales-tax-web.md). Pure functions; the engine stays authoritative. */
import type {
  AdjustmentReason,
  FilingFrequency,
  ReportingMethod,
  SalesTaxAbilities,
  TaxDocType,
  TaxPeriod,
} from '@/data/types';
import { withAppName } from '@/lib/app-name';
import { ApiError, errorMessage } from '@/lib/api/errors';
import type { Can } from '@/lib/permissions';
import { formatDate, fromIso, toIso } from '@/lib/dates';
import { parseMoney, type Cents } from '@/lib/money';

export type PeriodStatus = 'upcoming' | 'due' | 'overdue' | 'filed';
export type Problems = Record<string, string>;

export const STATUS_LABEL: Record<PeriodStatus, string> = {
  upcoming: 'Upcoming',
  due: 'Due',
  overdue: 'Overdue',
  filed: 'Filed',
};

export const STATUS_TONE: Record<PeriodStatus, 'neutral' | 'warning' | 'danger' | 'positive'> = {
  upcoming: 'neutral',
  due: 'warning',
  overdue: 'danger',
  filed: 'positive',
};

export const FREQUENCY_LABEL: Record<FilingFrequency, string> = {
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annual: 'Yearly',
};

export const METHOD_LABEL: Record<ReportingMethod, string> = {
  accrual: 'Accrual (when invoiced)',
  cash: 'Cash (when paid)',
};

export const REASON_LABEL: Record<AdjustmentReason, string> = {
  prior_period_error: 'Correction of an earlier period',
  credit: 'Credit or discount from the agency',
  penalty_interest: 'Penalty or interest',
  other: 'Other',
};

/** Text → integer cents (half away from zero on the third decimal); null when it isn't a number. */
export function parseTaxAmount(text: string): Cents | null {
  return parseMoney(text);
}

export function signedAdjustment(direction: 'increase' | 'decrease', cents: Cents): Cents {
  return direction === 'decrease' ? -Math.abs(cents) : Math.abs(cents);
}

/**
 * The engine has no filing deadline per period. Most agencies want the return by about the 20th of the month
 * after the period ends, so the screens show that as an estimate (the earlier common deadline, never a later one).
 */
export function estimatedDueDate(periodEnd: string): string {
  const d = fromIso(periodEnd);
  return toIso(new Date(d.getFullYear(), d.getMonth() + 1, 20));
}

export function periodStatus(p: TaxPeriod, today: string): PeriodStatus {
  if (p.filed) return 'filed';
  if (today <= p.periodEnd) return 'upcoming';
  return today <= estimatedDueDate(p.periodEnd) ? 'due' : 'overdue';
}

/** The period the overview shows: the oldest unfiled one that has ended, else the running (or latest) one. */
export function currentPeriod(periods: TaxPeriod[], today: string): TaxPeriod | null {
  if (!periods.length) return null;
  const sorted = [...periods].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const pending = sorted.find((p) => !p.filed && p.periodEnd < today);
  if (pending) return pending;
  return sorted.find((p) => p.periodStart <= today && today <= p.periodEnd) ?? sorted[sorted.length - 1]!;
}

/*
 * Which periods take what (SalesTax.service): a payment goes to any period that has started, filed or not (the
 * usual flow is file, then pay by the due date). Adjustments, and voiding an adjustment, need an unfiled period.
 */
const newestFirst = (periods: TaxPeriod[]) =>
  [...periods].sort((a, b) => b.periodStart.localeCompare(a.periodStart));

export function paymentPeriods(periods: TaxPeriod[], today: string): TaxPeriod[] {
  return newestFirst(periods.filter((p) => p.periodStart <= today));
}

export function adjustmentPeriods(periods: TaxPeriod[], today: string): TaxPeriod[] {
  return paymentPeriods(periods, today).filter((p) => !p.filed);
}

/** The period a new payment starts on: the oldest filed return still owed, else the overview's current period. */
export function paymentDefaultPeriod(periods: TaxPeriod[], today: string): TaxPeriod | null {
  const owedFiled = [...periods]
    .sort((a, b) => a.periodStart.localeCompare(b.periodStart))
    .find((p) => p.filed && p.owed > 0 && p.periodStart <= today);
  return owedFiled ?? currentPeriod(periods, today);
}

/** A payment can always be voided; an adjustment only while its period is unfiled. */
export function canVoid(
  doc: { type: TaxDocType; periodStart: string },
  periods: { periodStart: string; filed: boolean }[],
): boolean {
  if (doc.type === 'payment') return true;
  return !periods.find((p) => p.periodStart === doc.periodStart)?.filed;
}

/** What every agency is owed across all its periods (filed-but-unpaid included), in integer cents. */
export function totalOwed(periodsByAgency: TaxPeriod[][]): Cents {
  return periodsByAgency.reduce((sum, periods) => sum + periods.reduce((s, p) => s + p.owed, 0), 0);
}

/** The pairs the engine's SalesTax.controller checks for each action. */
export function salesTaxAbilities(can: Can): SalesTaxAbilities {
  const tax = (action: string) => can('TaxRate', action);
  return {
    create: tax('Create'),
    edit: tax('Edit'),
    file: tax('Edit'),
    pay: tax('Create') && can('Cashflow', 'Create'),
    adjust: tax('Create') && can('ManualJournal', 'Create'),
    voidPayment: tax('Delete') && can('Cashflow', 'Delete'),
    voidAdjustment: tax('Delete') && can('ManualJournal', 'Delete'),
  };
}

/**
 * Tick or untick a part of a combined rate. Parts already saved keep their saved order (the engine treats a new
 * order as a change, which a rate already on transactions refuses); new parts follow in the order ticked.
 */
export function toggleComponent(
  current: string[],
  id: string,
  checked: boolean,
  original: string[],
): string[] {
  if (!checked) return current.filter((x) => x !== id);
  if (current.includes(id)) return current;
  const next = [...current, id];
  const rank = new Map(
    next.map((x, i) => [x, original.includes(x) ? original.indexOf(x) : original.length + i]),
  );
  return next.sort((a, b) => rank.get(a)! - rank.get(b)!);
}

export function periodLabel(p: { periodStart: string; periodEnd: string }): string {
  return `${formatDate(p.periodStart)} – ${formatDate(p.periodEnd)}`;
}

function amountProblem(text: string): string | null {
  const cents = parseTaxAmount(text);
  if (text.trim() !== '' && cents === null) return 'Enter an amount like 125.00';
  if (cents === null || cents <= 0) return 'Enter an amount more than zero';
  return null;
}

export function paymentProblems(f: {
  periodStart: string;
  paymentDate: string;
  amount: string;
  bankAccountId: string;
}): Problems {
  const p: Problems = {};
  if (!f.periodStart) p.periodStart = 'Choose the period this pays';
  if (!f.paymentDate) p.paymentDate = 'Enter the payment date';
  const amount = amountProblem(f.amount);
  if (amount) p.amount = amount;
  if (!f.bankAccountId) p.bankAccountId = 'Choose the account the money comes from';
  return p;
}

/** The amount is entered positive; the Increase/Decrease choice gives it its sign. */
export function adjustmentProblems(f: {
  periodStart: string;
  adjustmentDate: string;
  amount: string;
  accountId: string;
  reason: string;
}): Problems {
  const p: Problems = {};
  if (!f.periodStart) p.periodStart = 'Choose the period to adjust';
  if (!f.adjustmentDate) p.adjustmentDate = 'Enter the adjustment date';
  const amount = amountProblem(f.amount);
  if (amount) p.amount = amount;
  if (!f.accountId) p.accountId = 'Choose an income or expense account';
  if (!f.reason) p.reason = 'Choose a reason';
  return p;
}

export function agencyProblems(f: { name: string; startDate: string }): Problems {
  const p: Problems = {};
  if (!f.name.trim()) p.name = 'Enter the agency name';
  if (!f.startDate) p.startDate = 'Enter the first day of the first period';
  else if (!f.startDate.endsWith('-01')) p.startDate = 'Filing periods start on the 1st of a month';
  else if (f.startDate < '2000-01-01') p.startDate = 'Use a date on or after 01/01/2000';
  return p;
}

export function combinedRateProblems(f: { name: string; code: string; componentIds: string[] }): Problems {
  const p: Problems = {};
  if (!f.name.trim()) p.name = 'Enter a name';
  if (!f.code.trim()) p.code = 'Enter a code';
  if (new Set(f.componentIds).size < 2) p.componentIds = 'Choose two or more rates';
  return p;
}

const FRIENDLY: Record<string, string> = {
  SALES_TAX_PERIOD_FILED:
    'That date falls in a sales tax period that is already filed. Reopen (unfile) the period first, or use a date in an open period.',
  TAX_PERIOD_FILED:
    'This period is already filed. Reopen (unfile) it first, or record the change in the next period.',
  TAX_PERIOD_NOT_FILED: 'This period isn’t filed, so there is nothing to reopen.',
  TAX_PERIOD_IN_FUTURE: 'This period hasn’t started yet, so it can’t be filed.',
  TAX_PERIOD_INVALID: 'That date isn’t the start of one of this agency’s periods.',
  TAX_PERIOD_START_INVALID: 'Filing periods start on the 1st of a month, on or after 01/01/2000.',
  SALES_TAX_FEATURE_NOT_ENABLED:
    'Sales tax is switched off for this company. Turn on sales tax in settings first.',
  TAX_AGENCY_NAME_EXISTS: 'Another agency already has this name.',
  TAX_AGENCY_INACTIVE: 'This agency is inactive. Make it active again before recording anything for it.',
  TAX_AGENCY_PERIODS_IN_USE:
    'This agency already has filings, payments or adjustments, so its filing frequency and start date are fixed.',
  TAX_AGENCY_METHOD_LOCKED: 'A period of this agency is filed, so its reporting method is fixed.',
  TAX_RATE_IN_USE: 'This rate is already on transactions, so it can’t move to another agency.',
  TAX_RATE_IS_COMBINED:
    'Combined rates take their agencies from their parts. Assign the individual rates instead.',
  COMPONENT_RATE_IN_COMBINED: 'This rate is part of a combined rate, so it must keep an agency.',
  COMPONENT_AGENCY_REQUIRED: 'Give every rate in a combined rate an agency first.',
  COMBINED_RATE_COMPONENTS_INVALID: 'A combined rate needs two or more different single rates.',
  COMBINED_RATE_IN_USE: 'This combined rate is already on transactions, so its parts can’t change.',
  TAX_PAYMENT_AMOUNT_INVALID: 'Enter an amount more than zero.',
  TAX_PAYMENT_ACCOUNT_INVALID: 'Pay from an active bank or cash account.',
  TAX_ADJUSTMENT_ACCOUNT_INVALID: 'Use an active income or expense account for the adjustment.',
  TAX_PAYMENT_ALREADY_VOIDED: 'This was already voided.',
  TAX_PAYMENT_NOT_FOUND: 'That payment or adjustment no longer exists.',
  TAX_AGENCY_NOT_FOUND: 'That agency no longer exists.',
  SALES_TAX_DATE_INVALID: 'That date isn’t a real calendar date. Check the date and try again.',
  TAX_LEDGER_UNBALANCED:
    'Evenbooks stopped this save because its tax entry would not balance. Nothing was saved. Please try again, and tell your administrator if it keeps happening.',
  TAX_RATE_NOT_FOUND: 'That tax rate no longer exists. Refresh the page to see the current rates.',
  COMBINED_RATE_NOT_FOUND: 'That combined rate no longer exists. Refresh the page to see the current rates.',
};

export const NO_PERMISSION =
  'Your role doesn’t allow this. Ask a company admin to give you access to sales tax.';

/** Engine error → plain words (known sales tax codes and 403); anything else keeps the general message. */
export function salesTaxErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 403) return NO_PERMISSION;
    const known = err.codes.map((c) => FRIENDLY[c]).filter(Boolean);
    if (known.length) return withAppName(known.join(' '));
  }
  return errorMessage(err);
}

/** True when the engine says sales tax is off for this company (the hub shows a notice instead of an error). */
export function isSalesTaxDisabled(err: unknown): boolean {
  return err instanceof ApiError && err.codes.includes('SALES_TAX_FEATURE_NOT_ENABLED');
}

const PAY_FROM_TYPES = ['bank', 'cash'];
const ADJUSTMENT_TYPES = ['income', 'other-income', 'expense', 'other-expense', 'cost-of-goods-sold'];

/** Accounts a tax payment can come from (the engine accepts active bank or cash accounts). */
export function payFromAccounts<T extends { accountType: string; active: boolean }>(accounts: T[]): T[] {
  return accounts.filter((a) => a.active && PAY_FROM_TYPES.includes(a.accountType));
}

/** Accounts an adjustment can post against (active income or expense accounts). */
export function adjustmentAccounts<T extends { accountType: string; active: boolean }>(accounts: T[]): T[] {
  return accounts.filter((a) => a.active && ADJUSTMENT_TYPES.includes(a.accountType));
}
