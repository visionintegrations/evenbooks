/**
 * Evenbooks: size limits for the upstream Import module's sheet reader.
 *
 * - xlsx (zip): every entry is inflated with a running cap before SheetJS sees the file.
 * - xlsx/xls: SheetJS stops after the row cap (`sheetRows`), and the declared range is checked.
 * - Anything else is read as text through the bounded CSV reader (no format sniffing; rows,
 *   columns and cells are capped before any cell is built).
 */
import * as XLSX from 'xlsx';
import { ServiceError } from '@/modules/Items/ServiceError';
import {
  assertSheetBounds,
  BoundedSheetError,
  readBoundedCsvSheet,
} from './boundedSheet';
import { zipInflatedSize } from '@/modules/ob/Migration/qbo/QboSheet';

export const IMPORT_MAX_ROWS = 50_000;
export const IMPORT_MAX_COLUMNS = 200;
export const IMPORT_MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const isZip = (b: Buffer) => b.length >= 2 && b[0] === 0x50 && b[1] === 0x4b;
const isOle = (b: Buffer) =>
  b.length >= OLE_SIGNATURE.length &&
  OLE_SIGNATURE.every((byte, i) => b[i] === byte);

const tooLarge = (message: string) =>
  new ServiceError('IMPORT_FILE_TOO_LARGE', message, {
    maxRows: IMPORT_MAX_ROWS,
    maxColumns: IMPORT_MAX_COLUMNS,
  });
const unreadable = () =>
  new ServiceError(
    'IMPORT_FILE_INVALID',
    'The file could not be read as CSV or Excel.',
  );

const fromBoundedError = (e: BoundedSheetError) => {
  if (e.reason === 'TOO_MANY_ROWS') {
    return tooLarge(
      `The file has more than ${IMPORT_MAX_ROWS} rows; split it into smaller files.`,
    );
  }
  if (e.reason === 'TOO_MANY_COLUMNS') {
    return tooLarge(`The file has more than ${IMPORT_MAX_COLUMNS} columns.`);
  }
  return unreadable();
};

/**
 * Reads an import upload into a workbook whose first sheet is within the row and column caps.
 * Throws ServiceError (IMPORT_FILE_TOO_LARGE / IMPORT_FILE_INVALID).
 */
export function readBoundedImportWorkbook(buffer: Buffer): XLSX.WorkBook {
  const limits = { maxRows: IMPORT_MAX_ROWS, maxColumns: IMPORT_MAX_COLUMNS };
  if (isZip(buffer) || isOle(buffer)) {
    if (isZip(buffer)) {
      const size = zipInflatedSize(buffer, IMPORT_MAX_UNCOMPRESSED_BYTES);
      if (size === null) throw unreadable();
      if (size === 'too-large') {
        throw tooLarge('The Excel file expands to more than 100 MB.');
      }
    }
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, {
        type: 'buffer',
        raw: true,
        // Header + cap + 1, so an oversized sheet is reported rather than cut short.
        sheetRows: IMPORT_MAX_ROWS + 2,
      });
    } catch {
      throw unreadable();
    }
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (sheet) {
      const fullref = sheet['!fullref'];
      try {
        assertSheetBounds(
          fullref ? { ...sheet, '!ref': fullref } : sheet,
          limits,
        );
      } catch (e) {
        if (e instanceof BoundedSheetError) throw fromBoundedError(e);
        throw e;
      }
    }
    return workbook;
  }
  try {
    const { worksheet } = readBoundedCsvSheet(buffer, limits);
    return { SheetNames: ['Sheet1'], Sheets: { Sheet1: worksheet } };
  } catch (e) {
    if (e instanceof BoundedSheetError) throw fromBoundedError(e);
    throw e;
  }
}
