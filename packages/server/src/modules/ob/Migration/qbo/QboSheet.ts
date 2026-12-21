import { inflateRawSync } from 'node:zlib';
import * as XLSX from 'xlsx';
import { fillUncachedFormulas } from './sheetFormulas';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  BoundedSheetError,
  SEPARATOR_SCAN_LINES,
  readBoundedCsvSheet,
} from '../../common/boundedSheet';
import { QBO_COLUMNS, QboColumnSpec, QboResource } from './QboColumns';
import {
  CellValue,
  cellText,
  isReportFooter,
  isTotalRow,
  normaliseHeader,
} from './QboValues';

export interface QboSheetRow {
  /** 1-based row number in the file, for error messages. */
  row: number;
  /** canonical field -> cell value */
  cells: Record<string, CellValue>;
}

export interface QboSheet {
  headerRow: number | null;
  /** canonical field -> header text as found in the file */
  columns: Record<string, string>;
  missing: string[];
  rows: QboSheetRow[];
}

const HEADER_SCAN_ROWS = 30;

/** Upload limits: compressed bytes, uncompressed workbook bytes, data rows and columns. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
export const MAX_SHEET_ROWS = 50_000;
export const MAX_SHEET_COLUMNS = 200;

/** Which upload limit was passed, so a client can word the message exactly. */
export type QboFileLimit = 'bytes' | 'uncompressed' | 'rows' | 'columns';

const tooLarge = (limit: QboFileLimit, message: string) =>
  new ServiceError('IMPORT_FILE_TOO_LARGE', message, {
    limit,
    maxFileBytes: MAX_FILE_BYTES,
    maxRows: MAX_SHEET_ROWS,
    maxColumns: MAX_SHEET_COLUMNS,
  });

const unreadable = () =>
  new ServiceError(
    'IMPORT_FILE_INVALID',
    'The file could not be read as CSV or Excel.',
  );
const tooManyRows = () =>
  tooLarge(
    'rows',
    `The file has more than ${MAX_SHEET_ROWS} rows; split it into smaller files.`,
  );
const tooManyColumns = () =>
  tooLarge('columns', `The file has more than ${MAX_SHEET_COLUMNS} columns.`);

/**
 * Reads a text upload through the bounded CSV reader: the format is never sniffed (a `.csv` that is really
 * SYLK/HTML/RTF/DIF is refused), the separator comes from a `sep=` hint or the first lines, and rows/columns
 * are capped before any cells are built. QuickBooks title rows sit above the header, so the row cap counts
 * them. maxHeaderBytes (32 KiB) caps the first line and the separator scan window; the real header line below
 * the title rows is bounded by the column and cell caps, not by bytes.
 */
function readCsvWorksheet(buffer: Buffer): XLSX.WorkSheet {
  try {
    return readBoundedCsvSheet(buffer, {
      maxRows: MAX_SHEET_ROWS + HEADER_SCAN_ROWS,
      maxColumns: MAX_SHEET_COLUMNS,
      maxHeaderBytes: 32 * 1024,
      // QuickBooks reports put a company name, a report title and a blank line above the header.
      separatorScanLines: SEPARATOR_SCAN_LINES,
    }).worksheet;
  } catch (e) {
    if (!(e instanceof BoundedSheetError)) throw e; // RangeError (bad limits) stays a 500
    if (e.reason === 'TOO_MANY_ROWS') throw tooManyRows();
    if (e.reason === 'TOO_MANY_COLUMNS') throw tooManyColumns();
    throw unreadable();
  }
}

/** The full 8-byte OLE compound-file signature of a legacy xls workbook. */
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** True for xlsx (zip) and legacy xls (OLE) payloads; anything else is read as text. */
const isZip = (buffer: Buffer) => buffer[0] === 0x50 && buffer[1] === 0x4b;
const isOle = (buffer: Buffer) =>
  buffer.length >= OLE_SIGNATURE.length &&
  OLE_SIGNATURE.every((byte, i) => buffer[i] === byte);
/** Starts like OLE but is not: neither a workbook nor a plausible CSV. */
const isBrokenOle = (buffer: Buffer) =>
  buffer[0] === 0xd0 && buffer[1] === 0xcf && !isOle(buffer);
const isBinaryWorkbook = (buffer: Buffer) => isZip(buffer) || isOle(buffer);

/**
 * Inflates every entry of a zip (xlsx) with a running output cap and returns the total uncompressed
 * size; 'too-large' once the cap is passed; null when the zip cannot be read or uses a compression
 * method other than stored/deflate. The sizes declared in zip headers are not trusted.
 */
export function zipInflatedSize(
  buffer: Buffer,
  cap = MAX_UNCOMPRESSED_BYTES,
): number | 'too-large' | null {
  try {
    const minEocd = 22;
    const from = Math.max(0, buffer.length - minEocd - 0xffff);
    let eocd = -1;
    for (let i = buffer.length - minEocd; i >= from; i--) {
      if (buffer.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return null;
    const entries = buffer.readUInt16LE(eocd + 10);
    let offset = buffer.readUInt32LE(eocd + 16);
    let total = 0;
    for (let n = 0; n < entries; n++) {
      if (buffer.readUInt32LE(offset) !== 0x02014b50) return null;
      const method = buffer.readUInt16LE(offset + 10);
      const compressed = buffer.readUInt32LE(offset + 20);
      const local = buffer.readUInt32LE(offset + 42);
      offset +=
        46 +
        buffer.readUInt16LE(offset + 28) +
        buffer.readUInt16LE(offset + 30) +
        buffer.readUInt16LE(offset + 32);
      if (buffer.readUInt32LE(local) !== 0x04034b50) return null;
      const start =
        local +
        30 +
        buffer.readUInt16LE(local + 26) +
        buffer.readUInt16LE(local + 28);
      if (start + compressed > buffer.length) return null;
      const data = buffer.subarray(start, start + compressed);
      const remaining = cap - total;
      let size: number;
      if (method === 0) {
        size = data.length;
      } else if (method === 8) {
        try {
          size = inflateRawSync(data, {
            maxOutputLength: remaining + 1,
          }).length;
        } catch (e: any) {
          if (e?.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) {
            return 'too-large';
          }
          return null;
        }
      } else {
        return null;
      }
      total += size;
      if (total > cap) return 'too-large';
    }
    return total;
  } catch {
    return null;
  }
}

/** Reads the first sheet as an array of rows (blank rows kept, so indexes are file rows). */
export function readSheetMatrix(buffer: Buffer): CellValue[][] {
  if (buffer.length > MAX_FILE_BYTES) {
    throw tooLarge('bytes', 'The file is larger than 10 MB.');
  }
  if (isZip(buffer)) {
    const size = zipInflatedSize(buffer);
    if (size === null) {
      throw new ServiceError(
        'IMPORT_FILE_INVALID',
        'The Excel file could not be read.',
      );
    }
    if (size === 'too-large') {
      throw tooLarge(
        'uncompressed',
        'The Excel file expands to more than 100 MB.',
      );
    }
  }
  if (isBrokenOle(buffer)) throw unreadable();
  let sheet: XLSX.WorkSheet | undefined;
  if (isBinaryWorkbook(buffer)) {
    // Parse at most one row past the cap, so an oversized sheet is reported rather than loaded.
    // Known gap: xlsx/xls is bounded by the byte/inflate caps, sheetRows and the range check below,
    // not by a pre-parse cell cap.
    try {
      const workbook = XLSX.read(buffer, {
        type: 'buffer',
        raw: true,
        sheetRows: MAX_SHEET_ROWS + HEADER_SCAN_ROWS + 1,
      });
      sheet = workbook.Sheets[workbook.SheetNames[0]];
      if (sheet) fillUncachedFormulas(sheet);
    } catch {
      throw unreadable();
    }
  } else {
    sheet = readCsvWorksheet(buffer);
  }
  if (!sheet) return [];
  // Checked again on the full range: sheetRows truncation counts blank lines, which the bounded
  // reader's record count skips, so a file padded with blank lines is refused rather than cut short.
  const ref = sheet['!fullref'] || sheet['!ref'];
  if (ref) {
    const range = XLSX.utils.decode_range(ref);
    if (range.e.r - range.s.r + 1 > MAX_SHEET_ROWS + HEADER_SCAN_ROWS) {
      throw tooManyRows();
    }
    if (range.e.c - range.s.c + 1 > MAX_SHEET_COLUMNS) {
      throw tooManyColumns();
    }
  }
  return XLSX.utils.sheet_to_json<CellValue[]>(sheet, {
    header: 1,
    raw: true,
    defval: '',
    blankrows: true,
  });
}

/** Maps a header row to canonical fields: each field takes its first alias present, each column is used once. */
export function mapHeader(
  resource: QboResource | QboColumnSpec,
  header: CellValue[],
): Record<string, number> {
  const spec = typeof resource === 'string' ? QBO_COLUMNS[resource] : resource;
  const normalised = header.map((h) => normaliseHeader(h));
  const used = new Set<number>();
  const mapped: Record<string, number> = {};
  for (const [field, aliases] of Object.entries(spec.fields)) {
    for (const alias of aliases) {
      const idx = normalised.findIndex(
        (h, i) => h && !used.has(i) && h === normaliseHeader(alias),
      );
      if (idx >= 0) {
        mapped[field] = idx;
        used.add(idx);
        break;
      }
    }
  }
  return mapped;
}

/**
 * Evenbooks G38: in a transaction file a "Total ..." cell can be a real line (an item or account named
 * "Total care"). Such a row is kept when that cell sits in a line-content column, or the row has a number.
 */
function isLineNamedTotal(
  spec: QboColumnSpec,
  mapping: Record<string, number>,
  raw: CellValue[],
  firstIdx: number,
): boolean {
  if (!spec.contentFields) return false;
  if (spec.contentFields.some((f) => mapping[f] === firstIdx)) return true;
  return 'num' in mapping && cellText(raw[mapping.num]) !== '';
}

/**
 * Parses a QuickBooks Online CSV/Excel export: skips report title rows, finds the header, maps columns,
 * and drops blank, total and footer rows. In grouped reports (open invoices, unpaid bills) a row with a
 * single filled cell names the customer/vendor of the rows below it.
 */
export function readQboSheet(resource: QboResource, buffer: Buffer): QboSheet {
  return readSheetWithSpec(QBO_COLUMNS[resource], buffer);
}

/** readQboSheet for any column spec (Evenbooks G38 transaction imports use their own specs). */
export function readSheetWithSpec(
  spec: QboColumnSpec,
  buffer: Buffer,
): QboSheet {
  const matrix = readSheetMatrix(buffer);
  const needed = spec.required.filter((f) => f !== spec.groupField);

  let headerIdx = -1;
  let mapping: Record<string, number> = {};
  let best = { idx: -1, mapping: {} as Record<string, number>, score: 0 };
  for (let i = 0; i < Math.min(matrix.length, HEADER_SCAN_ROWS); i++) {
    const m = mapHeader(spec, matrix[i]);
    const score = Object.keys(m).length;
    if (score > best.score) best = { idx: i, mapping: m, score };
    if (score >= Math.min(2, needed.length) && needed.every((f) => f in m)) {
      headerIdx = i;
      mapping = m;
      break;
    }
  }
  if (headerIdx < 0) {
    headerIdx = best.idx;
    mapping = best.mapping;
  }
  const missing = spec.required.filter(
    (f) => !(f in mapping) && f !== spec.groupField,
  );
  const columns: Record<string, string> = {};
  if (headerIdx >= 0) {
    for (const [field, idx] of Object.entries(mapping)) {
      columns[field] = cellText(matrix[headerIdx][idx]);
    }
  }
  const out: QboSheet = {
    headerRow: headerIdx >= 0 ? headerIdx + 1 : null,
    columns,
    missing,
    rows: [],
  };
  if (headerIdx < 0 || missing.length) return out;

  let group: string | null = null;
  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const raw = matrix[i] || [];
    const filled = raw
      .map((v, idx) => ({ idx, text: cellText(v) }))
      .filter((c) => c.text);
    if (!filled.length) continue;
    const first = filled[0].text;
    if (isReportFooter(first)) continue;
    if (
      isTotalRow(first) &&
      !isLineNamedTotal(spec, mapping, raw, filled[0].idx)
    ) {
      continue;
    }
    if (spec.groupField && filled.length === 1) {
      group = first;
      continue;
    }
    const cells: Record<string, CellValue> = {};
    for (const [field, idx] of Object.entries(mapping)) {
      const v = raw[idx];
      cells[field] = typeof v === 'number' ? v : cellText(v);
    }
    if (spec.groupField && !cellText(cells[spec.groupField]) && group) {
      cells[spec.groupField] = group;
    }
    out.rows.push({ row: i + 1, cells });
  }
  return out;
}
