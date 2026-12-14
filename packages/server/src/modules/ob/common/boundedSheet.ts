/**
 * Evenbooks: a bounded CSV reader for xlsx 0.18.5. A quote-aware pre-scan caps records, columns and cells
 * before xlsx builds a single cell, the field separator is passed explicitly so xlsx never sniffs one, and
 * first-byte sniffs that would send the text to another xlsx reader (SYLK, HTML, DIF, RTF, zip, OLE, DBF,
 * SocialCalc, BIFF, XML) are refused. Format-agnostic: it throws BoundedSheetError and each caller maps
 * the reason to its own error code. Moved out of the bank-feed CSV parser.
 */
import * as XLSX from 'xlsx';
import {
  extractSheetColumns,
  parseSheetToJson,
} from '@/modules/Import/sheet_utils';

/** Most columns a CSV may have by default. */
export const MAX_CSV_COLUMNS = 50;

/** Longest header (first) line accepted, checked before parsing. */
export const MAX_CSV_HEADER_BYTES = 8 * 1024;

/** How far an opted-in separator scan looks: lines, and bytes (also never past maxHeaderBytes). */
export const SEPARATOR_SCAN_LINES = 20;
const SEPARATOR_SCAN_BYTES = 32 * 1024;

/** Field separators a CSV may use. The first is the default. */
export const CSV_SEPARATORS = [',', ';', '\t', '|'] as const;
export type CsvSeparator = (typeof CSV_SEPARATORS)[number];

export type BoundedSheetErrorReason =
  | 'FORMAT_UNKNOWN'
  | 'TOO_MANY_ROWS'
  | 'TOO_MANY_COLUMNS';

/**
 * Thrown by the bounded reader. `max` is the limit that was passed (data rows for TOO_MANY_ROWS, columns
 * for TOO_MANY_COLUMNS); a cell-cap overflow is reported as TOO_MANY_ROWS.
 */
export class BoundedSheetError extends Error {
  constructor(
    readonly reason: BoundedSheetErrorReason,
    readonly max?: number,
  ) {
    super(
      `Bounded sheet: ${reason}${max === undefined ? '' : ` (max ${max})`}`,
    );
    this.name = 'BoundedSheetError';
  }
}

export interface BoundedCsvOptions {
  /** Most data rows (the header is not counted). */
  maxRows: number;
  /** Most columns per record. Default MAX_CSV_COLUMNS. */
  maxColumns?: number;
  /** Most cells in total. Default (maxRows + 1) * maxColumns. */
  maxCells?: number;
  /** Longest header line in UTF-8 bytes. Default MAX_CSV_HEADER_BYTES. */
  maxHeaderBytes?: number;
  /**
   * Without a `sep=` hint, how many leading lines to search for the separator (at most
   * SEPARATOR_SCAN_LINES, and never past maxHeaderBytes or 32 KiB). Default 1: the first line only. Report
   * exports with title rows above the header (QuickBooks) pass more.
   */
  separatorScanLines?: number;
}

interface Limits {
  maxRows: number;
  maxColumns: number;
  maxCells: number;
  maxHeaderBytes: number;
  separatorScanLines: number;
}

/**
 * Each limit that is passed must be a positive safe integer: NaN, Infinity, 0 or a fraction would disable or
 * break the bounds, so they are a programming error (RangeError), not a bad file.
 */
function assertLimits(opts: Partial<Record<keyof BoundedCsvOptions, unknown>>) {
  for (const [name, value] of Object.entries(opts ?? {})) {
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || (value as number) <= 0) {
      throw new RangeError(
        `Bounded sheet: ${name} must be a positive safe integer`,
      );
    }
  }
  if (opts?.maxRows === undefined) {
    throw new RangeError('Bounded sheet: maxRows is required');
  }
}

function limitsOf(opts: BoundedCsvOptions): Limits {
  assertLimits(opts);
  const maxColumns = opts.maxColumns ?? MAX_CSV_COLUMNS;
  return {
    maxRows: opts.maxRows,
    maxColumns,
    maxCells: opts.maxCells ?? (opts.maxRows + 1) * maxColumns,
    maxHeaderBytes: opts.maxHeaderBytes ?? MAX_CSV_HEADER_BYTES,
    separatorScanLines: Math.min(
      opts.separatorScanLines ?? 1,
      SEPARATOR_SCAN_LINES,
    ),
  };
}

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
    throw new BoundedSheetError('FORMAT_UNKNOWN');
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
    throw new BoundedSheetError('FORMAT_UNKNOWN');
  }
}

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const withoutBom = (bytes: Buffer) =>
  UTF8_BOM.every((b, i) => bytes[i] === b) ? bytes.subarray(3) : bytes;

/**
 * Runs the first-byte sniffs on the raw bytes (after a UTF-8 BOM), before any decoding, on a byte-for-byte
 * latin1 view, so a non-text payload is refused whatever encoding the text turns out to have.
 */
function assertPlainBytes(input: Buffer) {
  const bytes = withoutBom(input);
  const head = bytes.subarray(0, 64).toString('latin1');
  assertPlainCsv(head);
  assertPlainTextRoute(head, bytes);
}

const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });

/**
 * Decodes CSV bytes: UTF-8 when they are valid UTF-8 (the BOM is dropped), otherwise Windows-1252 (common
 * for bank and older Excel exports; every byte maps to a character, so this never yields U+FFFD and never
 * refuses the file), with latin1 as the last resort if the runtime lacks that decoder. The choice is for
 * the whole file: one stray non-UTF-8 byte means every other non-ASCII character is read as Windows-1252.
 */
function decodeCsvBytes(input: Buffer): string {
  const bytes = withoutBom(input);
  try {
    return UTF8_STRICT.decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(bytes);
    } catch {
      return bytes.toString('latin1');
    }
  }
}

/**
 * Checks a worksheet's declared range before anything expands it (header + maxRows rows). This does not
 * sniff or pre-scan anything: use readBoundedCsvSheet for untrusted input.
 */
export function assertSheetBounds(
  worksheet: XLSX.WorkSheet,
  opts: Pick<BoundedCsvOptions, 'maxRows' | 'maxColumns'>,
) {
  assertLimits(opts);
  const maxColumns = opts.maxColumns ?? MAX_CSV_COLUMNS;
  const ref = worksheet?.['!ref'];
  if (!ref) return;
  const range = XLSX.utils.decode_range(ref);
  if (range.e.r - range.s.r + 1 > opts.maxRows + 1) {
    throw new BoundedSheetError('TOO_MANY_ROWS', opts.maxRows);
  }
  if (range.e.c - range.s.c + 1 > maxColumns) {
    throw new BoundedSheetError('TOO_MANY_COLUMNS', maxColumns);
  }
}

const LINE_BREAK = /\r\n|\r|\n/;

/**
 * The text to pick the separator from when separatorScanLines > 1: the first separatorScanLines lines within
 * min(maxHeaderBytes, SEPARATOR_SCAN_BYTES), quoted fields removed. detectCsvSeparator then counts each
 * candidate over all of them, so the header and data rows outvote a title row that happens to hold another
 * candidate ("Acme, Inc." above a semicolon header). Only the separator comes from here: the caps are still
 * checked over the whole text by assertCsvShape. The quote stripping is simpler than assertCsvShape's rule;
 * that can only sway the separator choice, never the caps.
 */
function separatorWindow(text: string, limits: Limits): string {
  const cap = Math.min(limits.maxHeaderBytes, SEPARATOR_SCAN_BYTES);
  const window = Buffer.from(text.slice(0, cap), 'utf8')
    .subarray(0, cap)
    .toString('utf8')
    .replace(/\uFFFD$/, ''); // a character cut at the byte cap
  return window
    .replace(/"[^"]*"/g, '')
    .split(LINE_BREAK)
    .slice(0, limits.separatorScanLines)
    .join('\n');
}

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
  for (const sep of CSV_SEPARATORS) {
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
 * Throws when a record has more than maxColumns cells, when there are more than header + maxRows
 * non-blank records, or when the total passes maxCells. An unbalanced quote just makes one long cell, as
 * in xlsx.
 */
function assertCsvShape(text: string, separator: CsvSeparator, limits: Limits) {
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
      if (records > limits.maxRows + 1 || totalCells > limits.maxCells) {
        throw new BoundedSheetError('TOO_MANY_ROWS', limits.maxRows);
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
      if (cells > limits.maxColumns) {
        throw new BoundedSheetError('TOO_MANY_COLUMNS', limits.maxColumns);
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
 * - The first line may be at most maxHeaderBytes long.
 * - Without a hint the separator comes from the first line, or with separatorScanLines > 1 from the leading
 *   lines together (separatorWindow), so title rows above the header don't decide it.
 * - Records and cells are capped by assertCsvShape.
 */
function assertCsvBounds(
  content: string,
  limits: Limits,
): { text: string; separator: CsvSeparator } {
  let text = content.replace(/^\uFEFF+/, '');
  let hinted: CsvSeparator | null = null;
  const hint = /^sep=(.?)(\r\n|\r|\n|$)/i.exec(text);
  if (hint) {
    hinted = CSV_SEPARATORS.find((sep) => sep === hint[1]) ?? null;
    if (!hinted) throw new BoundedSheetError('FORMAT_UNKNOWN');
    text = text.slice(hint[0].length);
  }
  if (/^\uFEFF*sep=/i.test(text)) {
    throw new BoundedSheetError('FORMAT_UNKNOWN');
  }
  const headerEnd = text.search(LINE_BREAK);
  const headerLine = headerEnd < 0 ? text : text.slice(0, headerEnd);
  if (Buffer.byteLength(headerLine, 'utf8') > limits.maxHeaderBytes) {
    throw new BoundedSheetError('FORMAT_UNKNOWN');
  }
  const separator =
    hinted ??
    detectCsvSeparator(
      limits.separatorScanLines > 1
        ? separatorWindow(text, limits)
        : headerLine,
    );
  assertCsvShape(text, separator, limits);
  return { text, separator };
}

export interface BoundedCsvSheet {
  /** Data rows as header → value records (the Import module's `parseSheetToJson`). */
  rows: Array<Record<string, any>>;
  /** Header row values (the Import module's `extractSheetColumns`). */
  columns: string[];
  worksheet: XLSX.WorkSheet;
}

/**
 * Reads a CSV with the Import sheet reader's options, bounded: the text is checked by assertCsvBounds
 * first, the separator is passed explicitly (FS) so xlsx never guesses one, the reader stops after header +
 * maxRows (+1 so an overflow is still seen), and the parsed range is checked again. Any error thrown by
 * xlsx itself becomes FORMAT_UNKNOWN. Throws BoundedSheetError only.
 */
export function readBoundedCsvSheet(
  input: string | Buffer,
  opts: BoundedCsvOptions,
): BoundedCsvSheet {
  const limits = limitsOf(opts);
  let content: string;
  if (typeof input === 'string') {
    content = input;
  } else {
    assertPlainBytes(input);
    content = decodeCsvBytes(input);
  }
  assertPlainCsv(content);
  const { text, separator } = assertCsvBounds(content, limits);
  // Check again after a `sep=` line is removed: xlsx sniffs the format from the first bytes it gets.
  assertPlainCsv(text);
  const bytes = Buffer.from(text, 'utf8');
  assertPlainTextRoute(text, bytes);
  let workbook: XLSX.WorkBook;
  try {
    // Decoded text, not bytes: xlsx reads a delimited buffer as latin1, which garbles UTF-8.
    workbook = XLSX.read(text, {
      type: 'string',
      raw: true,
      FS: separator,
      sheetRows: limits.maxRows + 2,
    });
  } catch {
    // A reader crash (e.g. a TypeError deep in xlsx) is a bad file, not a server error.
    throw new BoundedSheetError('FORMAT_UNKNOWN');
  }
  const worksheet = workbook?.Sheets?.[workbook.SheetNames?.[0]];
  // Defensive: xlsx 0.18.5 builds an empty sheet for empty or blank text (rows and columns come back
  // empty, as before), but a missing sheet must be a bad file, not a TypeError.
  if (!worksheet) throw new BoundedSheetError('FORMAT_UNKNOWN');
  assertSheetBounds(worksheet, limits);
  return {
    rows: parseSheetToJson(worksheet),
    columns: extractSheetColumns(worksheet),
    worksheet,
  };
}
