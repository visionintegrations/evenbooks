/**
 * Evenbooks M1: value parsing for QuickBooks Online CSV/Excel exports.
 * See docs/evenbooks/design/m1-csv-import.md.
 */

export type CellValue = string | number | undefined | null;

/** Lower-case letters and digits only: "Product/Service Name" -> "productservicename". */
export const normaliseHeader = (value: unknown): string =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export const cellText = (value: CellValue): string =>
  value === undefined || value === null ? '' : String(value).trim();

/**
 * Parses an amount as QuickBooks exports it ("$1,234.56", "-12.00", "(12.00)") to integer cents.
 * Returns null for an empty cell and NaN for text that is not an amount.
 */
export function parseMoneyToCents(value: CellValue): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value * 100) : NaN;
  }
  let text = cellText(value);
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[$,\s]/g, '');
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(text)) return NaN;
  const cents = Math.round(Number(text) * 100);
  return negative ? -cents : cents;
}

export const centsToAmount = (cents: number): number => Math.round(cents) / 100;

const pad = (n: number) => String(n).padStart(2, '0');

const isValidYmd = (y: number, m: number, d: number) => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};

/** Excel day 25569 is 1970-01-01 (the 1900 date system). */
const excelSerialToYmd = (serial: number): string | null => {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const date = new Date(Math.round((serial - 25569) * 86400000));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
};

/** Parses MM/DD/YYYY, M/D/YY, YYYY-MM-DD and Excel serial dates to YYYY-MM-DD; null if invalid. */
export function parseQboDate(value: CellValue): string | null {
  if (typeof value === 'number') return excelSerialToYmd(value);
  const text = cellText(value);
  if (!text) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return isValidYmd(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  if (m) {
    const mo = Number(m[1]);
    const d = Number(m[2]);
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return isValidYmd(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }
  if (/^\d+(\.\d+)?$/.test(text)) return excelSerialToYmd(Number(text));
  return null;
}

/**
 * Parses a conversion / opening-balance date the user typed (YYYY-MM-DD or MM/DD/YYYY).
 * Stricter than parseQboDate: digit-only input is never read as an Excel serial
 * ("20251231" would otherwise land around year 57,000) and the year must be 1900-2100.
 */
export function parseConversionDate(value: CellValue): string | null {
  if (typeof value === 'number') return null;
  const text = cellText(value);
  if (!text || /^\d+(\.\d+)?$/.test(text)) return null;
  const date = parseQboDate(text);
  if (!date) return null;
  const year = Number(date.slice(0, 4));
  return year >= 1900 && year <= 2100 ? date : null;
}

/** "Parent:Child" -> ["Parent", "Child"]; empty segments are dropped. */
export const splitFullName = (value: string): string[] =>
  cellText(value)
    .split(':')
    .map((s) => s.trim())
    .filter(Boolean);

/** QuickBooks standard terms we can create when missing: "Net N" and "Due on receipt". */
export function parseTermsName(value: string): { dueDays: number } | null {
  const text = cellText(value).toLowerCase();
  if (/^due\s+on\s+receipt$/.test(text)) return { dueDays: 0 };
  const m = /^net\s*(\d{1,3})$/.exec(text);
  return m ? { dueDays: Number(m[1]) } : null;
}

/** Footer and basis lines QuickBooks appends to report exports. */
export const isReportFooter = (text: string): boolean =>
  /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday),\s/i.test(
    text,
  ) || /^(cash|accrual)\s+basis\b/i.test(text);

export const isTotalRow = (text: string): boolean => /^total\b/i.test(text);
