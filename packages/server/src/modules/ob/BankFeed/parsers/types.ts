/** One statement line, as read from a bank file (amount signed: negative = money out). */
export interface StatementRow {
  date: string;
  amountMilli: number;
  description: string;
  payee?: string | null;
  memo?: string | null;
  fitid?: string | null;
  checkNumber?: string | null;
  referenceNo?: string | null;
}

export type CsvDateFormat =
  | 'MM/DD/YYYY'
  | 'DD/MM/YYYY'
  | 'YYYY-MM-DD'
  | 'MM/DD/YY'
  | 'DD/MM/YY';

export const CSV_DATE_FORMATS: CsvDateFormat[] = [
  'MM/DD/YYYY',
  'DD/MM/YYYY',
  'YYYY-MM-DD',
  'MM/DD/YY',
  'DD/MM/YY',
];

export interface CsvMapping {
  dateColumn: string;
  descriptionColumn: string;
  amountMode: 'single' | 'debit_credit';
  amountColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  /** Single column only: the bank shows money out as positive numbers. */
  negate?: boolean;
  dateFormat: CsvDateFormat;
  payeeColumn?: string;
  referenceColumn?: string;
}
