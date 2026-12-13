import * as XLSX from 'xlsx';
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

/** True for xlsx (zip) and legacy xls (OLE) payloads; anything else is read as text. */
const isBinaryWorkbook = (buffer: Buffer) =>
  (buffer[0] === 0x50 && buffer[1] === 0x4b) ||
  (buffer[0] === 0xd0 && buffer[1] === 0xcf);

/** Reads the first sheet as an array of rows (blank rows kept, so indexes are file rows). */
export function readSheetMatrix(buffer: Buffer): CellValue[][] {
  const workbook = isBinaryWorkbook(buffer)
    ? XLSX.read(buffer, { type: 'buffer', raw: true })
    : XLSX.read(buffer.toString('utf8').replace(/^﻿/, ''), {
        type: 'string',
        raw: true,
      });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return [];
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
