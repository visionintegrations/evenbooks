import * as XLSX from 'xlsx';
import { ServiceError } from '@/modules/Items/ServiceError';
import { QBO_COLUMNS, QboResource } from './QboColumns';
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

const tooLarge = (message: string) =>
  new ServiceError('IMPORT_FILE_TOO_LARGE', message, {
    maxFileBytes: MAX_FILE_BYTES,
    maxRows: MAX_SHEET_ROWS,
    maxColumns: MAX_SHEET_COLUMNS,
  });

/** True for xlsx (zip) and legacy xls (OLE) payloads; anything else is read as text. */
const isZip = (buffer: Buffer) => buffer[0] === 0x50 && buffer[1] === 0x4b;
const isBinaryWorkbook = (buffer: Buffer) =>
  isZip(buffer) || (buffer[0] === 0xd0 && buffer[1] === 0xcf);

/**
 * Sum of the uncompressed sizes in a zip's central directory (cheap: no inflation), or null when the
 * directory cannot be read. Guards against zip bombs before the workbook is parsed.
 */
export function zipUncompressedSize(buffer: Buffer): number | null {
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
    if (
      offset + 46 > buffer.length ||
      buffer.readUInt32LE(offset) !== 0x02014b50
    ) {
      return null;
    }
    total += buffer.readUInt32LE(offset + 24);
    offset +=
      46 +
      buffer.readUInt16LE(offset + 28) +
      buffer.readUInt16LE(offset + 30) +
      buffer.readUInt16LE(offset + 32);
  }
  return total;
}

/** Reads the first sheet as an array of rows (blank rows kept, so indexes are file rows). */
export function readSheetMatrix(buffer: Buffer): CellValue[][] {
  if (buffer.length > MAX_FILE_BYTES) {
    throw tooLarge('The file is larger than 10 MB.');
  }
  if (isZip(buffer)) {
    const size = zipUncompressedSize(buffer);
    if (size === null) {
      throw new ServiceError(
        'IMPORT_FILE_INVALID',
        'The Excel file could not be read.',
      );
    }
    if (size > MAX_UNCOMPRESSED_BYTES) {
      throw tooLarge('The Excel file expands to more than 100 MB.');
    }
  }
  // Parse at most one row past the cap, so an oversized sheet is reported rather than loaded.
  const opts = { raw: true, sheetRows: MAX_SHEET_ROWS + HEADER_SCAN_ROWS + 1 };
  let workbook: XLSX.WorkBook;
  try {
    workbook = isBinaryWorkbook(buffer)
      ? XLSX.read(buffer, { ...opts, type: 'buffer' })
      : XLSX.read(buffer.toString('utf8').replace(/^\uFEFF/, ''), {
          ...opts,
          type: 'string',
        });
  } catch {
    throw new ServiceError(
      'IMPORT_FILE_INVALID',
      'The file could not be read as CSV or Excel.',
    );
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return [];
  const ref = sheet['!fullref'] || sheet['!ref'];
  if (ref) {
    const range = XLSX.utils.decode_range(ref);
    if (range.e.r - range.s.r + 1 > MAX_SHEET_ROWS + HEADER_SCAN_ROWS) {
      throw tooLarge(
        `The file has more than ${MAX_SHEET_ROWS} rows; split it into smaller files.`,
      );
    }
    if (range.e.c - range.s.c + 1 > MAX_SHEET_COLUMNS) {
      throw tooLarge(`The file has more than ${MAX_SHEET_COLUMNS} columns.`);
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
  resource: QboResource,
  header: CellValue[],
): Record<string, number> {
  const spec = QBO_COLUMNS[resource];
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
 * Parses a QuickBooks Online CSV/Excel export: skips report title rows, finds the header, maps columns,
 * and drops blank, total and footer rows. In grouped reports (open invoices, unpaid bills) a row with a
 * single filled cell names the customer/vendor of the rows below it.
 */
export function readQboSheet(resource: QboResource, buffer: Buffer): QboSheet {
  const spec = QBO_COLUMNS[resource];
  const matrix = readSheetMatrix(buffer);
  const needed = spec.required.filter((f) => f !== spec.groupField);

  let headerIdx = -1;
  let mapping: Record<string, number> = {};
  let best = { idx: -1, mapping: {} as Record<string, number>, score: 0 };
  for (let i = 0; i < Math.min(matrix.length, HEADER_SCAN_ROWS); i++) {
    const m = mapHeader(resource, matrix[i]);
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
    if (isTotalRow(first) || isReportFooter(first)) continue;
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
