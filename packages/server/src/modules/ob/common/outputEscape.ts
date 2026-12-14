/**
 * Evenbooks: escaping for user text placed into generated output.
 *
 * - `escapeHtml`: text placed into HTML that is rendered to PDF.
 * - `spreadsheetText`: text cells written to CSV. A cell that starts with `= + - @`, tab or CR
 *   is prefixed with `'` so a spreadsheet shows it as text instead of evaluating it. Plain
 *   numbers and formatted amounts such as `-1,200.00` or `-$5.00` are left unchanged.
 */
import type { WorkSheet } from 'xlsx';

export const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const FORMULA_START = /^[=+\-@\t\r]/;
// A sign followed only by digits, separators, spaces, currency symbols, percent or parentheses.
const SIGNED_AMOUNT = /^[+-][\s()$¢-¥₠-⃏]*\d[\d.,\s()%$¢-¥₠-⃏]*$/;

export const spreadsheetText = (value: string): string => {
  if (typeof value !== 'string' || !FORMULA_START.test(value)) return value;
  if (SIGNED_AMOUNT.test(value)) return value;
  return `'${value}`;
};

/**
 * Escapes every string cell of a SheetJS worksheet in place (used right before CSV output).
 * Numeric, boolean and date cells are not touched.
 */
export const escapeWorksheetText = (worksheet: WorkSheet): WorkSheet => {
  for (const address of Object.keys(worksheet)) {
    if (address.startsWith('!')) continue;
    const cell = worksheet[address];
    if (!cell || cell.t !== 's' || typeof cell.v !== 'string') continue;
    const escaped = spreadsheetText(cell.v);
    if (escaped !== cell.v) {
      cell.v = escaped;
      delete cell.w;
      delete cell.h;
      delete cell.r;
    }
  }
  return worksheet;
};
