/**
 * Pure view-model for the tie-out screens (set-up and results). No React here; tested in tie-out-logic.test.ts.
 * Money values are the engine's decimal strings and are only ever formatted as text.
 */
import type { MatchRule, TieOutBasis, TieOutLine, TieOutReport, TieOutRun } from '@/data/engine/tieOut';
import { TieOutError } from '@/data/engine/tieOut';
import { errorMessage } from '@/lib/api/errors';

export interface ReportInfo {
  key: TieOutReport;
  name: string;
  blurb: string;
  /** P&L compares a date range; the others compare balances on one date. */
  range: boolean;
  /** The kind of thing each row is, for the second column heading. */
  subject: 'Account' | 'Customer' | 'Vendor';
}

export const REPORTS: ReportInfo[] = [
  {
    key: 'trial-balance',
    name: 'Trial Balance',
    blurb: 'Debit and credit balance of every account on one date.',
    range: false,
    subject: 'Account',
  },
  {
    key: 'balance-sheet',
    name: 'Balance Sheet',
    blurb: 'Assets, liabilities and equity on one date.',
    range: false,
    subject: 'Account',
  },
  {
    key: 'profit-loss',
    name: 'Profit and Loss',
    blurb: 'Income and expenses over a date range.',
    range: true,
    subject: 'Account',
  },
  {
    key: 'ar-aging',
    name: 'A/R Aging Summary',
    blurb: 'What each customer owes, by how overdue it is.',
    range: false,
    subject: 'Customer',
  },
  {
    key: 'ap-aging',
    name: 'A/P Aging Summary',
    blurb: 'What you owe each vendor, by how overdue it is.',
    range: false,
    subject: 'Vendor',
  },
];

export const reportInfo = (key: TieOutReport): ReportInfo =>
  REPORTS.find((r) => r.key === key) ?? REPORTS[0]!;

/** Steps to get the export out of QuickBooks Online, in our own words. */
export const EXPORT_HINT =
  'In QuickBooks Online, open the same report and set the same dates and accounting method. Leave its ' +
  'standard columns as they are (no split by month and no comparison columns), then export it to Excel or CSV ' +
  'and upload that file here without editing it.';

// --- Set-up -----------------------------------------------------------------------------------------------

export interface SetupDates {
  asOf: string;
  fromDate: string;
  toDate: string;
}

/**
 * Default dates: the opening-balance (conversion) date when there is one, otherwise today. P&L runs from the
 * start of that date's calendar year to the date itself.
 */
export function prefillDates(conversionDate: string | null, today: string): SetupDates {
  const end = conversionDate ?? today;
  return { asOf: end, fromDate: `${end.slice(0, 4)}-01-01`, toDate: end };
}

/**
 * True when a P&L period starts on or before the conversion date. Opening balances bring in balance-sheet
 * amounts only, so income and expenses before that date are not in Evenbooks and the comparison can't tie.
 */
export function plStartsBeforeConversion(fromDate: string, conversionDate: string | null): boolean {
  return Boolean(conversionDate && fromDate && fromDate <= conversionDate);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Problems that block submitting the set-up form (empty when it can be sent). */
export function setupProblems(input: {
  report: TieOutReport;
  dates: SetupDates;
  file: { name: string; size: number } | null;
}): string[] {
  const out: string[] = [];
  if (reportInfo(input.report).range) {
    if (!ISO.test(input.dates.fromDate) || !ISO.test(input.dates.toDate))
      out.push('Enter a start and end date.');
    else if (input.dates.fromDate > input.dates.toDate) out.push('The start date is after the end date.');
  } else if (!ISO.test(input.dates.asOf)) {
    out.push('Enter the report date.');
  }
  if (!input.file) out.push('Choose the exported file.');
  else if (!/\.(csv|xlsx)$/i.test(input.file.name)) out.push('Upload a .csv or .xlsx file.');
  else if (input.file.size > MAX_FILE_BYTES) out.push('The file is larger than 10 MB.');
  return out;
}

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

// --- Errors -----------------------------------------------------------------------------------------------

export type RunErrorView =
  | {
      kind: 'confirm-dates';
      fileDates: { fromDate: string | null; toDate: string | null };
      chosenDates: { fromDate: string | null; toDate: string | null };
    }
  | { kind: 'message'; text: string; rows: { row: number; message: string }[] };

/** Engine error code -> message in our own words. */
export const ERROR_TEXT: Record<string, string> = {
  TIEOUT_REPORT_TYPE_MISMATCH:
    'This file looks like a different report from the one you picked. Pick the matching report or upload the right file.',
  TIEOUT_MULTI_COLUMN_UNSUPPORTED:
    'This export has more than one amount column (for example months or a comparison). Run the report again with a single total column and re-export it.',
  TIEOUT_BAD_AMOUNT: 'Some amounts in the file could not be read.',
  TIEOUT_COLUMNS_MISSING:
    'The file is missing the amount columns this report needs. Export the report again without changing its columns.',
  TIEOUT_FILE_TOO_LARGE: 'The file is larger than 10 MB.',
  TIEOUT_FILE_INVALID: 'We could not read this file. Upload the .csv or .xlsx file exactly as exported.',
  TIEOUT_FILE_TYPE: 'Upload a .csv or .xlsx file.',
  TIEOUT_FILE_REQUIRED: 'Choose the exported file.',
  TIEOUT_DATES_REQUIRED: 'The file has no report dates we can read. Enter the dates to compare.',
  TIEOUT_DATE_INVALID: 'One of the dates is not a valid date.',
  TIEOUT_BUSY: 'Another comparison is still running. Wait a moment, then try again.',
  TIEOUT_LINE_UNKNOWN: 'This comparison changed since you opened it. Reload it and map the lines again.',
};

type Payload = {
  file?: { fromDate?: string | null; toDate?: string | null };
  chosen?: { fromDate?: string | null; toDate?: string | null };
  rows?: { row: number; message: string }[];
};

export function runErrorView(err: unknown): RunErrorView {
  if (err instanceof TieOutError) {
    const p = (err.payload ?? {}) as Payload;
    if (err.code === 'TIEOUT_DATES_MISMATCH') {
      return {
        kind: 'confirm-dates',
        fileDates: { fromDate: p.file?.fromDate ?? null, toDate: p.file?.toDate ?? null },
        chosenDates: { fromDate: p.chosen?.fromDate ?? null, toDate: p.chosen?.toDate ?? null },
      };
    }
    const text = ERROR_TEXT[err.code];
    if (text) {
      const rows = Array.isArray(p.rows) ? p.rows.slice(0, 20) : [];
      return { kind: 'message', text, rows };
    }
  }
  return { kind: 'message', text: errorMessage(err), rows: [] };
}

// --- Results ----------------------------------------------------------------------------------------------

export type ResultTab = 'all' | 'differences' | 'unmatched';

export interface LineGroup {
  section: string;
  lines: TieOutLine[];
}

/** Lines shown on a tab: matched lines plus the unmatched QuickBooks lines, filtered. */
export function linesForTab(run: Pick<TieOutRun, 'lines' | 'unmatchedQbo'>, tab: ResultTab): TieOutLine[] {
  const all = [...run.lines, ...run.unmatchedQbo];
  if (tab === 'differences') return all.filter((l) => l.status === 'diff');
  if (tab === 'unmatched') return all.filter((l) => l.status === 'unmatched');
  return all;
}

/** Groups lines by section, sections in order of first appearance, lines in their given order. */
export function groupBySection(lines: TieOutLine[]): LineGroup[] {
  const groups: LineGroup[] = [];
  const index = new Map<string, LineGroup>();
  for (const l of lines) {
    const name = l.section || 'Other';
    let g = index.get(name);
    if (!g) {
      g = { section: name, lines: [] };
      index.set(name, g);
      groups.push(g);
    }
    g.lines.push(l);
  }
  return groups;
}

const isZero = (v: string) => /^-?0*(\.0*)?$/.test(v.trim());

/** Unmatched QuickBooks lines that carry an amount (zero lines don't stop a tie). */
export const nonZeroUnmatchedQbo = (run: Pick<TieOutRun, 'unmatchedQbo'>) =>
  run.unmatchedQbo.filter((l) => l.qbo.some((v) => !isZero(v)));

/** Number of things to look at: differing lines/totals plus unmatched lines with an amount on either side. */
export function issueCount(run: Pick<TieOutRun, 'counts' | 'unmatchedQbo' | 'unmatchedEvenbooks'>): number {
  return run.counts.differences + nonZeroUnmatchedQbo(run).length + run.unmatchedEvenbooks.length;
}

export function badge(run: Pick<TieOutRun, 'ties' | 'counts' | 'unmatchedQbo' | 'unmatchedEvenbooks'>): {
  text: string;
  tone: 'positive' | 'danger';
} {
  if (run.ties) return { text: 'Ties to the cent', tone: 'positive' };
  const n = issueCount(run);
  if (n === 0) return { text: 'Does not tie', tone: 'danger' };
  return { text: `${n} ${n === 1 ? 'difference' : 'differences'}`, tone: 'danger' };
}

export function tabCounts(run: Pick<TieOutRun, 'lines' | 'unmatchedQbo' | 'unmatchedEvenbooks'>) {
  return {
    all: run.lines.length + run.unmatchedQbo.length,
    differences: linesForTab(run, 'differences').length,
    unmatched: run.unmatchedQbo.length + run.unmatchedEvenbooks.length,
  };
}

export const MATCH_RULE_LABEL: Record<MatchRule, string> = {
  manual: 'Mapped by you',
  'external-id': 'Imported link',
  fixed: 'Standard line',
  name: 'Same name',
  'leaf-name': 'Same name (last part)',
  number: 'Same account number',
  total: 'Report total',
  combined: 'Combined lines',
};

export const matchRuleLabel = (rule: MatchRule | null) => (rule ? MATCH_RULE_LABEL[rule] : '—');

/** Whether an unmatched line can be mapped by hand (plain lines only, not totals or computed rows). */
export const isMappable = (l: TieOutLine) => l.status === 'unmatched' && l.kind === 'line';

/**
 * "1234.5" -> "1,234.50", "-0.01" -> "-0.01". String-only (no float maths); empty/null -> "".
 * Inputs that are not plain decimals are shown as they are.
 */
export function formatDecimal(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  const v = String(value).trim();
  const m = /^(-)?(\d*)(?:\.(\d*))?$/.exec(v);
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) return v;
  const whole = (m[2] || '0').replace(/^0+(?=\d)/, '');
  const frac = ((m[3] ?? '') + '00').slice(0, Math.max(2, (m[3] ?? '').length));
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const negative = m[1] === '-' && !isZero(v);
  return `${negative ? '-' : ''}${grouped}.${frac}`;
}

export const isZeroAmount = isZero;

/** "Profit and Loss, Jan 1 – Mar 31, 2026"-style period text from ISO dates. */
export function periodText(
  run: Pick<TieOutRun, 'report' | 'fromDate' | 'toDate'>,
  fmt: (iso: string) => string,
) {
  return reportInfo(run.report).range && run.fromDate
    ? `${fmt(run.fromDate)} – ${fmt(run.toDate)}`
    : `As of ${fmt(run.toDate)}`;
}

export const basisLabel = (b: TieOutBasis | null | undefined) =>
  b === 'cash' ? 'Cash basis' : b === 'accrual' ? 'Accrual basis' : 'Basis not stated';

/** An ISO timestamp as the viewer's local calendar date (YYYY-MM-DD), not the UTC date. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
