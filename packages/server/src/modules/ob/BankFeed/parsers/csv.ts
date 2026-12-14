/**
 * Evenbooks C1: CSV bank statements. The file is read with xlsx using the engine Import module's reader
 * options plus a row limit (`Import/sheet_utils` helpers, used read-only), then the bank mapping is
 * applied: date format, single signed amount or debit/credit columns.
 */
import * as XLSX from 'xlsx';
import {
  extractSheetColumns,
  parseSheetToJson,
} from '@/modules/Import/sheet_utils';
import { BankFeedError, bankFeedError } from '../BankFeed.errors';
import { parseAmountToMilli } from '../money';
import type { CsvDateFormat, CsvMapping, StatementRow } from './types';
import { CSV_DATE_FORMATS } from './types';
import { MAX_STATEMENT_ROWS } from './ofx';

/** Most columns a statement CSV may have (real statements have fewer than 30). */
export const MAX_CSV_COLUMNS = 50;

/** Most cells the reader may build (header + MAX_STATEMENT_ROWS rows x MAX_CSV_COLUMNS): defence in depth. */
export const MAX_CSV_CELLS = (MAX_STATEMENT_ROWS + 1) * MAX_CSV_COLUMNS;

/**
 * The sheet reader sniffs the format from the first bytes, so a ".csv" that is really SYLK (`ID;`), HTML
 * (`<table`), DIF (`TABLE`), RTF (`{\rt`), a zip/xlsx (`PK`) or an OLE/xls file would be parsed as that
 * format. Refuse those.
 */
const OTHER_FORMAT = /^(id;|<|table|pk|\{\\rt)/i;
const OLE_SIGNATURE = '\u00d0\u00cf\u0011\u00e0';

function assertPlainCsv(content: string) {
  const head = content.replace(/^\uFEFF/, '').trimStart();
  if (
    OTHER_FORMAT.test(head) ||
    head.startsWith(OLE_SIGNATURE) ||
    // A text CSV never has control characters (other than tab/CR/LF) in its first bytes.
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(head.slice(0, 16))
  ) {
    throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
  }
}

/** First bytes xlsx 0.18.5 `readSync` takes as a dBASE (DBF) version byte. */
const DBF_VERSION_BYTES = [0x02, 0x03, 0x30, 0x31, 0x83, 0x8b, 0x8c, 0xf5];

/**
 * xlsx 0.18.5 picks a reader from the first bytes even when FS is given (`readSync`, then
 * `PRN.to_workbook`). assertPlainCsv covers most of that switch; this refuses the remaining starts that would
 * not reach the delimited-text reader: DBF (`0`/`1` followed by small bytes), SocialCalc, a bare SYLK `ID`
 * record, tab + control byte (BIFF) and a 3-byte character followed by `<` (XML).
 */
function assertPlainTextRoute(text: string, bytes: Buffer) {
  const [b0, b1, b2, b3] = [bytes[0], bytes[1], bytes[2], bytes[3]];
  if (
    (DBF_VERSION_BYTES.includes(b0) && b2 <= 0x0c && b3 <= 0x1f) ||
    /^\s*socialcalc:/i.test(text) ||
    /^id([;\r\n]|$)/i.test(text) ||
    (b0 === 0x09 && b1 <= 0x08) ||
    (b0 === 0xef && b3 === 0x3c) ||
    /^[\n\r ]*</.test(text)
  ) {
    throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
  }
}

/** Checks the worksheet's declared range before anything expands it (header + MAX_STATEMENT_ROWS rows). */
export function assertSheetBounds(worksheet: XLSX.WorkSheet) {
  const ref = worksheet?.['!ref'];
  if (!ref) return;
  const range = XLSX.utils.decode_range(ref);
  if (range.e.r - range.s.r + 1 > MAX_STATEMENT_ROWS + 1) {
    throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_ROWS, {
      max: MAX_STATEMENT_ROWS,
    });
  }
  if (range.e.c - range.s.c + 1 > MAX_CSV_COLUMNS) {
    throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_COLUMNS, {
      max: MAX_CSV_COLUMNS,
    });
  }
}

/** Longest header (first) line accepted, checked before parsing. */
export const MAX_CSV_HEADER_BYTES = 8 * 1024;

/** Field separators a bank CSV may use. The first is the default. */
const SEPARATORS = [',', ';', '\t', '|'] as const;
type CsvSeparator = (typeof SEPARATORS)[number];

const LINE_BREAK = /\r\n|\r|\n/;
const QUOTE = 0x22;
const CR = 0x0d;
const LF = 0x0a;

/**
 * Picks the field separator from the header line: the candidate that occurs most often outside quoted
 * fields, comma on a tie. It is passed to xlsx explicitly so the reader never sniffs one on its own.
 */
export function detectCsvSeparator(headerLine: string): CsvSeparator {
  const unquoted = headerLine.replace(/"[^"]*"/g, '');
  const countOf = (ch: string) => unquoted.split(ch).length - 1;
  let best: CsvSeparator = ',';
  let bestCount = countOf(',');
  for (const sep of SEPARATORS) {
    const n = countOf(sep);
    if (n > bestCount) {
      best = sep;
      bestCount = n;
    }
  }
  return best;
}

/**
 * Walks the text the way xlsx 0.18 splits a CSV with an explicit separator (`dsv_to_sheet_str`), so the
 * caps hold for the cells xlsx will actually build:
 * - a quote toggles quoted mode only when the current field STARTS with a quote (so `""` is an escape);
 * - outside quoted mode the separator ends a cell, and `\r\n`, a lone `\r` or `\n` ends a record.
 * Throws when a record has more than MAX_CSV_COLUMNS cells, when there are more than header +
 * MAX_STATEMENT_ROWS non-blank records, or when the total passes MAX_CSV_CELLS. An unbalanced quote just
 * makes one long cell, as in xlsx.
 */
function assertCsvShape(text: string, separator: CsvSeparator) {
  const sep = separator.charCodeAt(0);
  let records = 0;
  let totalCells = 0;
  let cells = 1;
  let blank = true;
  let inQuotes = false;
  let fieldStart = text.charCodeAt(0);
  const endRecord = () => {
    if (!blank) {
      records += 1;
      totalCells += cells;
      if (records > MAX_STATEMENT_ROWS + 1 || totalCells > MAX_CSV_CELLS) {
        throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_ROWS, {
          max: MAX_STATEMENT_ROWS,
        });
      }
    }
    cells = 1;
    blank = true;
  };
  for (let i = 0; i < text.length; i += 1) {
    const cc = text.charCodeAt(i);
    if (cc === QUOTE) {
      if (fieldStart === QUOTE) inQuotes = !inQuotes;
      blank = false;
    } else if (!inQuotes && cc === sep) {
      cells += 1;
      blank = false;
      if (cells > MAX_CSV_COLUMNS) {
        throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_COLUMNS, {
          max: MAX_CSV_COLUMNS,
        });
      }
      fieldStart = text.charCodeAt(i + 1);
    } else if (!inQuotes && (cc === CR || cc === LF)) {
      if (cc === CR && text.charCodeAt(i + 1) === LF) i += 1;
      endRecord();
      fieldStart = text.charCodeAt(i + 1);
    } else if (cc !== 0x20 && cc !== 0x09) {
      blank = false;
    }
  }
  endRecord();
}

/**
 * Bounds the CSV before the sheet reader builds any cells. Returns the text to parse and the separator to
 * read it with.
 * - An Excel `sep=X` hint line is honoured only for the four separators and is removed. Any `sep=` line
 *   left after that is refused: xlsx would let it override FS with any character.
 * - The header line may be at most MAX_CSV_HEADER_BYTES long.
 * - Records and cells are capped by assertCsvShape.
 */
export function assertCsvBounds(content: string): {
  text: string;
  separator: CsvSeparator;
} {
  let text = content.replace(/^\uFEFF+/, '');
  let hinted: CsvSeparator | null = null;
  const hint = /^sep=(.?)(\r\n|\r|\n|$)/i.exec(text);
  if (hint) {
    hinted = SEPARATORS.find((sep) => sep === hint[1]) ?? null;
    if (!hinted) throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
    text = text.slice(hint[0].length);
  }
  if (/^\uFEFF*sep=/i.test(text)) {
    throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
  }
  const headerEnd = text.search(LINE_BREAK);
  const headerLine = headerEnd < 0 ? text : text.slice(0, headerEnd);
  if (Buffer.byteLength(headerLine, 'utf8') > MAX_CSV_HEADER_BYTES) {
    throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
  }
  const separator = hinted ?? detectCsvSeparator(headerLine);
  assertCsvShape(text, separator);
  return { text, separator };
}

/**
 * Reads the CSV with the Import sheet reader's options, bounded: the text is checked by assertCsvBounds
 * first, the separator is passed explicitly (FS) so xlsx never guesses one, the reader stops after header +
 * MAX_STATEMENT_ROWS (+1 so an overflow is still seen), and the parsed range is checked again.
 */
function readSheet(content: string): [Array<Record<string, any>>, string[]] {
  assertPlainCsv(content);
  const { text, separator } = assertCsvBounds(content);
  // Check again after a `sep=` line is removed: xlsx sniffs the format from the first bytes it gets.
  assertPlainCsv(text);
  const bytes = Buffer.from(text, 'utf8');
  assertPlainTextRoute(text, bytes);
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(bytes, {
      type: 'buffer',
      raw: true,
      FS: separator,
      sheetRows: MAX_STATEMENT_ROWS + 2,
    });
  } catch {
    // A reader crash (e.g. a TypeError deep in xlsx) is a bad file, not a server error.
    throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
  }
  const worksheet = workbook.Sheets[workbook.SheetNames[0]];
  assertSheetBounds(worksheet);
  return [parseSheetToJson(worksheet), extractSheetColumns(worksheet)];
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
