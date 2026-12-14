/**
 * Evenbooks C1: CSV bank statements. The file is read by the shared bounded CSV reader
 * (`ob/common/boundedSheet`, which uses the engine Import module's reader options plus a row limit), then
 * the bank mapping is applied: date format, single signed amount or debit/credit columns.
 */
import type * as XLSX from 'xlsx';
import {
  BoundedSheetError,
  MAX_CSV_COLUMNS,
  assertSheetBounds as assertBoundedSheet,
  readBoundedCsvSheet,
} from '../../common/boundedSheet';
import { BankFeedError, bankFeedError } from '../BankFeed.errors';
import { parseAmountToMilli } from '../money';
import type { CsvDateFormat, CsvMapping, StatementRow } from './types';
import { CSV_DATE_FORMATS } from './types';
import { MAX_STATEMENT_ROWS } from './ofx';

export {
  MAX_CSV_COLUMNS,
  MAX_CSV_HEADER_BYTES,
} from '../../common/boundedSheet';

/** Most cells the reader may build (header + MAX_STATEMENT_ROWS rows x MAX_CSV_COLUMNS): defence in depth. */
export const MAX_CSV_CELLS = (MAX_STATEMENT_ROWS + 1) * MAX_CSV_COLUMNS;

const BOUNDS = {
  maxRows: MAX_STATEMENT_ROWS,
  maxColumns: MAX_CSV_COLUMNS,
  maxCells: MAX_CSV_CELLS,
};

/** Runs a bounded-sheet step and maps its BoundedSheetError to the bank-feed error codes. */
function withBankFeedErrors<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof BoundedSheetError)) throw e;
    switch (e.reason) {
      case 'TOO_MANY_ROWS':
        throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_ROWS, {
          max: MAX_STATEMENT_ROWS,
        });
      case 'TOO_MANY_COLUMNS':
        throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_COLUMNS, {
          max: MAX_CSV_COLUMNS,
        });
      default:
        throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
    }
  }
}

/** Checks the worksheet's declared range before anything expands it (header + MAX_STATEMENT_ROWS rows). */
export function assertSheetBounds(worksheet: XLSX.WorkSheet) {
  withBankFeedErrors(() => assertBoundedSheet(worksheet, BOUNDS));
}

/** Reads the CSV with the shared bounded reader (see `readBoundedCsvSheet`). */
function readSheet(content: string): [Array<Record<string, any>>, string[]] {
  const { rows, columns } = withBankFeedErrors(() =>
    readBoundedCsvSheet(content, BOUNDS),
  );
  return [rows, columns];
}

/** Header columns of the CSV file (first row). */
export function readCsvColumns(content: string): string[] {
  const [, columns] = readSheet(content);
  return columns.map((c) => String(c).trim()).filter(Boolean);
}

/** First rows as header → value records, for the mapping preview. */
export function readCsvSample(content: string, limit = 5) {
  const [data] = readSheet(content);
  return data.slice(0, limit).map((row) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) out[String(k).trim()] = cell(v);
    return out;
  });
}

const cell = (v: unknown): string =>
  v === null || v === undefined ? '' : String(v).trim();

/** Parses a statement date in the given format → `YYYY-MM-DD`, or null when invalid. */
export function parseStatementDate(
  value: string,
  format: CsvDateFormat,
): string | null {
  const parts = value
    .trim()
    .split(/[/.\-\s]+/)
    .filter(Boolean);
  if (parts.length < 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  let y: number, m: number, d: number;
  switch (format) {
    case 'YYYY-MM-DD':
      [y, m, d] = parts.map(Number);
      break;
    case 'MM/DD/YYYY':
    case 'MM/DD/YY':
      [m, d, y] = parts.map(Number);
      break;
    case 'DD/MM/YYYY':
    case 'DD/MM/YY':
      [d, m, y] = parts.map(Number);
      break;
    default:
      return null;
  }
  if (format.endsWith('/YY') && y < 100) y += 2000;
  if (y < 1900 || y > 2999) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function validateMapping(mapping: CsvMapping, columns: string[]) {
  const has = (c?: string) => !!c && columns.includes(c);
  const amountOk =
    mapping?.amountMode === 'single'
      ? has(mapping.amountColumn)
      : mapping?.amountMode === 'debit_credit'
        ? has(mapping.debitColumn) && has(mapping.creditColumn)
        : false;
  const optionalOk = [mapping?.payeeColumn, mapping?.referenceColumn].every(
    (c) => !c || has(c),
  );
  if (
    !mapping ||
    !has(mapping.dateColumn) ||
    !has(mapping.descriptionColumn) ||
    !amountOk ||
    !optionalOk ||
    !CSV_DATE_FORMATS.includes(mapping.dateFormat)
  ) {
    throw bankFeedError(BankFeedError.BANK_FEED_CSV_MAPPING_INVALID, {
      columns,
    });
  }
}

/** Applies the mapping to every data row. Any invalid row rejects the whole file. */
export function parseCsvStatement(
  content: string,
  mapping: CsvMapping,
): StatementRow[] {
  const [data, rawColumns] = readSheet(content);
  const columns = rawColumns.map((c) => String(c).trim());
  validateMapping(mapping, columns);
  if (data.length > MAX_STATEMENT_ROWS) {
    throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_ROWS, {
      max: MAX_STATEMENT_ROWS,
    });
  }

  const rows: StatementRow[] = [];
  data.forEach((raw, i) => {
    const row: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) row[String(k).trim()] = cell(v);
    const rowNumber = Number((raw as any).__rowNum__ ?? i + 1) + 1;
    if (Object.values(row).every((v) => v === '')) return;

    const fail = (field: string) => {
      throw bankFeedError(BankFeedError.BANK_FEED_CSV_ROW_INVALID, {
        row: rowNumber,
        field,
      });
    };

    let amountMilli: number;
    if (mapping.amountMode === 'single') {
      const v = row[mapping.amountColumn!] ?? '';
      if (v === '') return;
      const a = parseAmountToMilli(v);
      if (a === null) return fail('amount');
      amountMilli = mapping.negate ? -a : a;
    } else {
      const debitText = row[mapping.debitColumn!] ?? '';
      const creditText = row[mapping.creditColumn!] ?? '';
      const debit = debitText === '' ? 0 : parseAmountToMilli(debitText);
      const credit = creditText === '' ? 0 : parseAmountToMilli(creditText);
      if (debit === null) return fail('debit');
      if (credit === null) return fail('credit');
      // The column decides the direction: debit = money out, credit = money in.
      amountMilli = Math.abs(credit) - Math.abs(debit);
    }
    if (amountMilli === 0) return;

    const date = parseStatementDate(
      row[mapping.dateColumn] ?? '',
      mapping.dateFormat,
    );
    if (!date) return fail('date');

    const description = row[mapping.descriptionColumn] ?? '';
    rows.push({
      date,
      amountMilli,
      description,
      payee: mapping.payeeColumn ? row[mapping.payeeColumn] || null : null,
      memo: null,
      fitid: null,
      checkNumber: null,
      referenceNo: mapping.referenceColumn
        ? row[mapping.referenceColumn] || null
        : null,
    });
  });
  return rows;
}
