/**
 * Evenbooks M3: parser for the summary report exports (CSV or XLSX) that QuickBooks Online produces.
 * These are indented hierarchies with a title block, not flat lists. See docs/evenbooks/design/m3-tie-out.md.
 */
import { ServiceError } from '@/modules/Items/ServiceError';
import { readSheetMatrix } from '../../Migration/qbo/QboSheet';
import {
  CellValue,
  cellText,
  isReportFooter,
  isTotalRow,
  normaliseHeader,
  parseQboDate,
} from '../../Migration/qbo/QboValues';
import { parseMoneyToCentsBig } from '../money';
import {
  ParsedReport,
  QboLine,
  QboLineKind,
  TieOutBasis,
  TieOutReport,
  isAgingReport,
} from '../TieOut.types';

const HEADER_SCAN_ROWS = 30;
export const MAX_INDENT_LEVELS = 20;
/**
 * Longest label or section heading cell accepted. Real account names are far shorter; longer cells
 * are rejected rather than truncated, since truncating could make two different names match.
 */
export const MAX_CELL_CHARS = 500;
/**
 * Budget for the characters of all candidate names and section paths built from one report. Each row
 * joins up to MAX_INDENT_LEVELS headings, so without it the output can be many times the upload size.
 */
export const MAX_PARSED_CHARS = 20_000_000;
/**
 * Title and date rows are untrusted upload text: only their first characters are matched, so a huge
 * cell cannot make the regexes below expensive.
 */
export const TITLE_MATCH_CHARS = 200;
const titleProbe = (text: string) => text.slice(0, TITLE_MATCH_CHARS);

/** Our own keyword list per report type, matched against the title block. */
const REPORT_KEYWORDS: Array<[TieOutReport, RegExp]> = [
  ['trial-balance', /\btrial\s+balance\b/i],
  ['profit-loss', /\bprofit\s*(and|&)\s*loss\b|\bincome\s+statement\b/i],
  ['balance-sheet', /\bbalance\s+sheet\b|\bfinancial\s+position\b/i],
  ['ar-aging', /\b(a\/?r|receivables?)\b.{0,80}\bag(e)?ing\b/i],
  ['ap-aging', /\b(a\/?p|payables?)\b.{0,80}\bag(e)?ing\b/i],
];

const AGING_COLUMNS = ['current', '130', '3160', '6190', '91andover', 'total'];
const AGING_ALIASES: Record<string, string> = {
  over90: '91andover',
  '91over': '91andover',
  '91': '91andover',
  '91plus': '91andover',
};

/** Normalised report-total labels -> our total keys. */
const TOTAL_LABELS: Record<TieOutReport, Record<string, string>> = {
  'trial-balance': { total: 'total' },
  'profit-loss': {
    totalincome: 'income',
    totalrevenue: 'income',
    totalcostofgoodssold: 'cogs',
    totalcostofsales: 'cogs',
    grossprofit: 'gross_profit',
    totalexpenses: 'expenses',
    netoperatingincome: 'net_operating_income',
    totalotherincome: 'other_income',
    totalotherexpenses: 'other_expenses',
    totalotherexpense: 'other_expenses',
    netotherincome: 'net_other_income',
    netincome: 'net_income',
  },
  'balance-sheet': {
    totalassets: 'assets',
    totalliabilities: 'liabilities',
    totalequity: 'equity',
    totalliabilitiesandequity: 'liabilities_equity',
    totalliabilitiesequity: 'liabilities_equity',
    totalliabilitiesandshareholdersequity: 'liabilities_equity',
    totalliabilitiesandstockholdersequity: 'liabilities_equity',
    netincome: 'net_income',
  },
  'ar-aging': { total: 'total' },
  'ap-aging': { total: 'total' },
};

/**
 * Looks a total label up, accepting QuickBooks' "Total for <X>" spelling of "Total <X>"
 * (normalised: "totalfor..." -> "total...").
 */
export const totalKeyOf = (
  labels: Record<string, string>,
  normalised: string,
): string | null =>
  labels[normalised] ??
  labels[normalised.replace(/^totalfor(?=.)/, 'total')] ??
  null;

/** Rows that are computed by the report, not accounts. */
const COMPUTED_LABELS = new Set([
  'grossprofit',
  'netoperatingincome',
  'netotherincome',
  'netincome',
]);

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

const pad = (n: number) => String(n).padStart(2, '0');

const monthIndex = (name: string): number => {
  const lower = name.toLowerCase().replace(/\.$/, '');
  if (lower.length < 3) return -1;
  return MONTHS.findIndex((m) => m.startsWith(lower));
};

const lastDay = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 0)).getUTCDate();

interface DatePart {
  y: number | null;
  m: number;
  d: number | null;
}

/** "December 31, 2025", "Dec 31 2025", "December 31", "December 2025", "12/31/2025", "2025-12-31". */
function parseDatePart(text: string): DatePart | null {
  const t = text.trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  const numeric = parseQboDate(t.replace(/ /g, ''));
  if (numeric && /[\/-]/.test(t)) {
    const [y, m, d] = numeric.split('-').map(Number);
    return { y, m, d };
  }
  let m = /^([A-Za-z]+\.?) (\d{1,2})(?: (\d{4}))?$/.exec(t);
  if (m && monthIndex(m[1]) >= 0) {
    return {
      y: m[3] ? Number(m[3]) : null,
      m: monthIndex(m[1]) + 1,
      d: Number(m[2]),
    };
  }
  m = /^([A-Za-z]+\.?) (\d{4})$/.exec(t);
  if (m && monthIndex(m[1]) >= 0) {
    return { y: Number(m[2]), m: monthIndex(m[1]) + 1, d: null };
  }
  return null;
}

const ymd = (p: DatePart, end: boolean): string | null => {
  if (p.y === null) return null;
  const d = p.d ?? (end ? lastDay(p.y, p.m) : 1);
  if (d < 1 || d > lastDay(p.y, p.m)) return null;
  return `${p.y}-${pad(p.m)}-${pad(d)}`;
};

/** Parses the title-block date line into a range; `from` is null for "as of" lines. */
export function parseDateLine(
  text: string,
): { from: string | null; to: string } | null {
  let t = titleProbe(cellText(text));
  const asOf = /^as\s+of\s+(.+)$/i.exec(t);
  if (asOf) {
    const p = parseDatePart(asOf[1]);
    const to = p ? ymd(p, true) : null;
    return to ? { from: null, to } : null;
  }
  t = t.replace(/\s+(through|thru|to)\s+/i, ' - ');
  const parts = t.split(/\s+[-–—]\s+/);
  if (parts.length === 2) {
    const a = parseDatePart(parts[0]);
    const b = parseDatePart(parts[1]);
    if (!a || !b) return null;
    if (a.y === null) a.y = b.y;
    const from = ymd(a, false);
    const to = ymd(b, true);
    return from && to ? { from, to } : null;
  }
  if (parts.length === 1) {
    const p = parseDatePart(t);
    if (p && p.y !== null) {
      if (p.d === null) {
        return { from: ymd(p, false), to: ymd(p, true) as string };
      }
      const to = ymd(p, true);
      return to ? { from: null, to } : null;
    }
  }
  return null;
}

export function detectReportType(text: string): TieOutReport | null {
  const probe = titleProbe(text);
  for (const [report, re] of REPORT_KEYWORDS) {
    if (re.test(probe)) return report;
  }
  return null;
}

const NUMBER_FIRST = /^(\d[\d.-]{0,19})\s+(.+)$/;
const NUMBER_LAST = /^(.+?)\s+\((\d[\d.-]{0,19})\)$/;

/** Splits a leading "1000 Name" or trailing "Name (1000)" account number off a label. */
export function splitAccountNumber(label: string): {
  name: string;
  number: string | null;
} {
  let m = NUMBER_FIRST.exec(label);
  if (m) return { name: m[2].trim(), number: m[1] };
  m = NUMBER_LAST.exec(label);
  if (m) return { name: m[1].trim(), number: m[2] };
  return { name: label, number: null };
}

const fail = (code: string, message: string, payload?: unknown) =>
  new ServiceError(code, message, payload ?? null);

/** Reads the matrix, mapping M1's file errors to tie-out codes. */
function readMatrix(buffer: Buffer): CellValue[][] {
  try {
    return readSheetMatrix(buffer);
  } catch (e: any) {
    if (e instanceof ServiceError) {
      const code =
        e.errorType === 'IMPORT_FILE_TOO_LARGE'
          ? 'TIEOUT_FILE_TOO_LARGE'
          : 'TIEOUT_FILE_INVALID';
      throw fail(code, e.message, e.payload);
    }
    throw e;
  }
}

const rawText = (v: CellValue): string =>
  v === undefined || v === null ? '' : String(v);

const leadingSpaces = (v: CellValue): number => {
  const m = /^[\s\u00a0]*/.exec(rawText(v));
  return m ? m[0].replace(/\t/g, '    ').length : 0;
};

interface Header {
  idx: number;
  amountCols: number[];
  columnNames: string[];
}

function findHeader(report: TieOutReport, matrix: CellValue[][]): Header {
  const limit = Math.min(matrix.length, HEADER_SCAN_ROWS);
  for (let i = 0; i < limit; i++) {
    const row = (matrix[i] || []).map((c) => normaliseHeader(c));
    if (report === 'trial-balance') {
      const d = row.indexOf('debit');
      const c = row.indexOf('credit');
      if (d > 0 && c > 0) {
        return {
          idx: i,
          amountCols: [d, c],
          columnNames: [cellText(matrix[i][d]), cellText(matrix[i][c])],
        };
      }
      continue;
    }
    if (isAgingReport(report)) {
      const norm = row.map((h) => AGING_ALIASES[h] ?? h);
      if (norm.includes('current') && norm.includes('total')) {
        const cols = AGING_COLUMNS.map((k) => norm.indexOf(k));
        if (cols.some((c) => c < 1)) {
          throw fail(
            'TIEOUT_COLUMNS_MISSING',
            'The aging export must have Current, 1-30, 31-60, 61-90, 91 and over and Total columns.',
            { found: (matrix[i] || []).map((c) => cellText(c)) },
          );
        }
        return {
          idx: i,
          amountCols: cols,
          columnNames: cols.map((c) => cellText(matrix[i][c])),
        };
      }
      continue;
    }
    // P&L and BS: the first row with an empty first cell and at least one other header.
    const first = cellText(matrix[i]?.[0]);
    const others = row
      .map((h, idx) => ({ h, idx }))
      .filter((c) => c.idx > 0 && c.h);
    if (!first && others.length && i > 0) {
      if (others.length > 1) {
        throw fail(
          'TIEOUT_MULTI_COLUMN_UNSUPPORTED',
          'The export has more than one amount column. Run the report with a single Total column and export it again.',
          { columns: others.map((c) => cellText(matrix[i][c.idx])) },
        );
      }
      return {
        idx: i,
        amountCols: [others[0].idx],
        columnNames: [cellText(matrix[i][others[0].idx])],
      };
    }
  }
  if (report === 'profit-loss' || report === 'balance-sheet') {
    // No header row at all: label in the first column, amount in the second.
    return { idx: -1, amountCols: [1], columnNames: ['Total'] };
  }
  throw fail(
    'TIEOUT_COLUMNS_MISSING',
    report === 'trial-balance'
      ? 'No header row with Debit and Credit columns was found.'
      : 'No header row with the aging columns was found.',
  );
}

const normName = (s: string) => s.trim().replace(/\s+/g, ' ');

/**
 * Parses one summary report export. `expected` is the report the user picked: a title naming another
 * report is TIEOUT_REPORT_TYPE_MISMATCH.
 */
export function parseReport(
  expected: TieOutReport,
  buffer: Buffer,
  limits: { maxParsedChars?: number } = {},
): ParsedReport {
  const maxParsedChars = limits.maxParsedChars ?? MAX_PARSED_CHARS;
  let parsedChars = 0;
  const matrix = readMatrix(buffer);
  let header: ReturnType<typeof findHeader>;
  try {
    header = findHeader(expected, matrix);
  } catch (err) {
    // The header search depends on the picked report, so a file for another report usually fails
    // here first (a trial balance's Debit/Credit row looks like a multi-column P&L header). Name the
    // real problem when the title says which report it is.
    for (const r of matrix.slice(0, 5)) {
      const text = (r || [])
        .map((c) => cellText(c))
        .filter(Boolean)
        .join(' ');
      const type = text ? detectReportType(text) : null;
      if (type && type !== expected) {
        throw fail(
          'TIEOUT_REPORT_TYPE_MISMATCH',
          `The file looks like a different report ("${text}") from the one picked (${expected}).`,
          { detected: type, expected },
        );
      }
      if (type) break;
    }
    throw err;
  }
  const titleRows = matrix
    .slice(0, header.idx >= 0 ? header.idx : Math.min(matrix.length, 5))
    .map((r) =>
      (r || [])
        .map((c) => cellText(c))
        .filter(Boolean)
        .join(' '),
    )
    .filter(Boolean);

  let title: string | null = null;
  let dateLine: string | null = null;
  let dates: { from: string | null; to: string } | null = null;
  let detected: TieOutReport | null = null;
  for (const text of titleRows) {
    const type = detectReportType(text);
    if (type && !detected) {
      detected = type;
      title = text;
      continue;
    }
    const parsed = !dates ? parseDateLine(text) : null;
    if (parsed) {
      dates = parsed;
      dateLine = text;
    }
  }
  if (detected && detected !== expected) {
    throw fail(
      'TIEOUT_REPORT_TYPE_MISMATCH',
      `The file looks like a different report ("${title}") from the one picked (${expected}).`,
      { detected, expected },
    );
  }
  const company = titleRows.find((t) => t !== title && t !== dateLine) ?? null;

  const labelLimit = Math.min(...header.amountCols);
  const totalLabels = TOTAL_LABELS[expected];
  let basis: TieOutBasis = 'accrual';
  const lines: QboLine[] = [];
  const errors: Array<{ row: number; message: string }> = [];
  const stack: Array<{ name: string; indent: number }> = [];
  const indents = new Set<number>();
  for (let i = header.idx + 1; i < matrix.length; i++) {
    const raw = matrix[i] || [];
    for (let c = 0; c < labelLimit; c++) {
      if (cellText(raw[c])) {
        indents.add(c * 100 + leadingSpaces(raw[c]));
        break;
      }
    }
  }
  const indented = indents.size > 1;

  for (let i = header.idx + 1; i < matrix.length; i++) {
    const raw = matrix[i] || [];
    let labelCol = -1;
    for (let c = 0; c < labelLimit; c++) {
      if (cellText(raw[c])) {
        labelCol = c;
        break;
      }
    }
    const amountCells = header.amountCols.map((c) => raw[c]);
    const hasAmount = amountCells.some((v) => cellText(v) !== '');
    if (labelCol < 0 && !hasAmount) continue;
    const label = labelCol >= 0 ? normName(cellText(raw[labelCol])) : '';
    if (label.length > MAX_CELL_CHARS) {
      throw fail(
        'TIEOUT_FILE_INVALID',
        `Row ${i + 1} has a label longer than ${MAX_CELL_CHARS} characters.`,
      );
    }

    if (!hasAmount && isReportFooter(label)) {
      const b = /^(cash|accrual)\s+basis/i.exec(label);
      if (b) basis = b[1].toLowerCase() as TieOutBasis;
      continue;
    }
    if (!hasAmount && /^(\w+day,|\d{1,2}\/\d{1,2}\/\d{2,4}\s)/i.test(label)) {
      continue;
    }
    const indent = labelCol * 100 + leadingSpaces(raw[labelCol]);
    const normalised = normaliseHeader(label);
    const total = isTotalRow(label);

    // Leaving a section by indentation (leading spaces or label column). Files without any
    // indentation only close sections on their "Total ..." rows.
    if (indented) {
      while (
        stack.length &&
        stack[stack.length - 1].indent >= indent + (total ? 1 : 0)
      ) {
        stack.pop();
      }
    }

    if (!hasAmount) {
      if (!label) continue;
      stack.push({ name: label, indent });
      if (stack.length > MAX_INDENT_LEVELS) {
        throw fail(
          'TIEOUT_FILE_INVALID',
          `The report nests deeper than ${MAX_INDENT_LEVELS} levels.`,
        );
      }
      continue;
    }

    const cents: string[] = [];
    let bad = false;
    for (const v of amountCells) {
      const parsed = parseMoneyToCentsBig(
        typeof v === 'number' ? v : rawText(v),
      );
      if (parsed === null) {
        bad = true;
        errors.push({
          row: i + 1,
          message: `"${cellText(v).slice(0, 40)}" is not an amount with at most two decimals.`,
        });
        break;
      }
      cents.push(parsed.toString());
    }
    if (bad) continue;

    let kind: QboLineKind = 'line';
    let totalKey: string | null = null;
    if (total) {
      kind = 'total';
      totalKey = totalKeyOf(totalLabels, normalised);
      // "Total Equipment" closes the "Equipment" heading.
      const closes = normaliseHeader(label.replace(/^total\s*(for\s+)?/i, ''));
      const at = stack.map((s) => normaliseHeader(s.name)).lastIndexOf(closes);
      if (at >= 0) stack.length = at;
    } else if (COMPUTED_LABELS.has(normalised)) {
      kind = 'computed';
      totalKey = totalKeyOf(totalLabels, normalised);
    }

    const { name, number } = splitAccountNumber(label);
    const sections = stack.map((s) => s.name);
    const candidates: string[] = [];
    const add = (base: string) => {
      for (let s = 0; s <= sections.length; s++) {
        const prefix = sections.slice(s).map((p) => splitAccountNumber(p).name);
        const parts =
          prefix.length &&
          normaliseHeader(prefix[prefix.length - 1]) === normaliseHeader(base)
            ? prefix
            : [...prefix, base];
        const full = parts.join(':');
        if (!candidates.includes(full)) candidates.push(full);
      }
    };
    add(label);
    if (number) add(name);
    for (const c of candidates) parsedChars += c.length;
    for (const p of sections) parsedChars += p.length;
    if (parsedChars > maxParsedChars) {
      throw fail(
        'TIEOUT_FILE_INVALID',
        'The report is too large to compare: its nested section names expand past the size limit.',
      );
    }

    lines.push({
      key: `r${i + 1}`,
      row: i + 1,
      label,
      name,
      number,
      candidates,
      sections,
      kind,
      totalKey,
      cents,
    });
  }

  if (errors.length) {
    throw fail(
      'TIEOUT_BAD_AMOUNT',
      `${errors.length} row(s) have amounts that could not be read.`,
      { rows: errors.slice(0, 50) },
    );
  }
  if (!lines.length) {
    throw fail('TIEOUT_FILE_EMPTY', 'The file has no report rows.');
  }
  return {
    report: expected,
    company,
    title,
    dateLine,
    fromDate: dates?.from ?? null,
    toDate: dates?.to ?? null,
    basis,
    columns: header.columnNames,
    lines,
  };
}
