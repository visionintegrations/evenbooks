import { Injectable } from '@nestjs/common';
import { BankFeedError, bankFeedError } from '../BankFeed.errors';
import { detectFormat, parseOfx } from '../parsers/ofx';
import {
  parseCsvStatement,
  readCsvColumns,
  readCsvSample,
} from '../parsers/csv';
import type {
  FileBankFeedProvider,
  ParsedStatement,
  StatementFile,
} from './BankFeedProvider';

const extFormat = (name?: string): 'ofx' | 'csv' | null => {
  const ext = (name || '').toLowerCase().split('.').pop();
  if (ext === 'ofx' || ext === 'qfx' || ext === 'qbo') return 'ofx';
  if (ext === 'csv' || ext === 'txt') return 'csv';
  return null;
};

/** Upload from file: OFX / QFX / QBO (SGML or XML) and CSV with a column mapping. */
@Injectable()
export class FileProvider implements FileBankFeedProvider {
  readonly id = 'file';
  readonly label = 'Upload from file (CSV, OFX, QFX, QBO)';
  readonly kind = 'file' as const;

  isEnabled() {
    return true;
  }

  parse(file: StatementFile): ParsedStatement {
    const sniffed = detectFormat(file.content);
    const format = file.format ?? sniffed ?? extFormat(file.fileName);
    if (!format || !sniffed) {
      throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
    }
    if (format === 'ofx') {
      if (sniffed !== 'ofx') {
        throw bankFeedError(BankFeedError.BANK_FEED_FORMAT_UNKNOWN);
      }
      const st = parseOfx(file.content);
      return {
        format: 'ofx',
        rows: st.transactions,
        ledgerBalanceMilli: st.ledgerBalanceMilli,
        ledgerBalanceDate: st.ledgerBalanceDate,
        warnings:
          (file.content.match(/<(CC)?STMTRS>/gi) || []).length > 1
            ? ['The file has more than one statement; only the first was read.']
            : [],
      };
    }
    const columns = readCsvColumns(file.content);
    if (!columns.length)
      throw bankFeedError(BankFeedError.BANK_FEED_FILE_EMPTY);
    const sample = readCsvSample(file.content);
    if (!file.csv) {
      return { format: 'csv', rows: [], columns, sample, needsMapping: true };
    }
    const rows = parseCsvStatement(file.content, file.csv);
    if (!rows.length) throw bankFeedError(BankFeedError.BANK_FEED_FILE_EMPTY);
    return { format: 'csv', rows, columns, sample };
  }
}
