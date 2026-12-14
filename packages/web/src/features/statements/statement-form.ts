/** Statement form rules (B3, spec field order: type, statement date, balance status, start/end). */
import type { StatementParams, StatementRecipient, StatementType } from '@/data/sales-docs';
import { addDays } from '@/lib/dates';

export const STATEMENT_TYPES: { value: StatementType; label: string }[] = [
  { value: 'balance_forward', label: 'Balance forward' },
  { value: 'open_item', label: 'Open item (last 365 days)' },
  { value: 'transaction', label: 'Transaction statement' },
];

/** Most customers one Print or Preview opens (one PDF each). */
export const PDF_CAP = 20;

/** Balance forward and transaction statements cover a date range; open item lists what is open on the date. */
export const usesDateRange = (t: StatementType) => t !== 'open_item';

export interface StatementFormValues {
  statementType: StatementType;
  statementDate: string;
  startDate: string;
  endDate: string;
}

export function defaultStatementForm(today: string): StatementFormValues {
  return {
    statementType: 'balance_forward',
    statementDate: today,
    startDate: addDays(today, -30),
    endDate: today,
  };
}

export function toStatementParams(v: StatementFormValues): StatementParams {
  return usesDateRange(v.statementType)
    ? {
        statementType: v.statementType,
        statementDate: v.statementDate,
        startDate: v.startDate,
        endDate: v.endDate,
      }
    : { statementType: v.statementType, statementDate: v.statementDate };
}

/** Message for an invalid form, or null. */
export function statementFormError(v: StatementFormValues): string | null {
  if (!v.statementDate) return 'Enter the statement date.';
  if (usesDateRange(v.statementType)) {
    if (!v.startDate || !v.endDate) return 'Enter the start and end dates.';
    if (v.startDate > v.endDate) return 'The start date is after the end date.';
  }
  return null;
}

/** Rows ticked by default: every recipient with a balance. */
export function defaultSelection(rows: StatementRecipient[]): Set<string> {
  return new Set(rows.filter((r) => r.balance !== 0).map((r) => r.customerId));
}

export function printError(selected: number): string | null {
  if (selected === 0) return 'Select at least one customer.';
  if (selected > PDF_CAP) return `Print or preview at most ${PDF_CAP} customers at a time.`;
  return null;
}
