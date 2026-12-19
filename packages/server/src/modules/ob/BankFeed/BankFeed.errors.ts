import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

/** Evenbooks C1 bank feed error codes. See docs/evenbooks/design/c1-bank-feed.md. */
export enum BankFeedError {
  BANK_FEED_ACCOUNT_INVALID = 'BANK_FEED_ACCOUNT_INVALID',
  BANK_FEED_CURRENCY_UNSUPPORTED = 'BANK_FEED_CURRENCY_UNSUPPORTED',
  BANK_FEED_FILE_EMPTY = 'BANK_FEED_FILE_EMPTY',
  BANK_FEED_FILE_TOO_LARGE = 'BANK_FEED_FILE_TOO_LARGE',
  BANK_FEED_TOO_MANY_ROWS = 'BANK_FEED_TOO_MANY_ROWS',
  BANK_FEED_TOO_MANY_COLUMNS = 'BANK_FEED_TOO_MANY_COLUMNS',
  BANK_FEED_MATCH_ALREADY_MATCHED = 'BANK_FEED_MATCH_ALREADY_MATCHED',
  BANK_FEED_MATCH_ACCOUNT_MISMATCH = 'BANK_FEED_MATCH_ACCOUNT_MISMATCH',
  BANK_FEED_MATCH_DUPLICATE = 'BANK_FEED_MATCH_DUPLICATE',
  BANK_FEED_MATCH_PAYMENT_OF_DOCUMENT = 'BANK_FEED_MATCH_PAYMENT_OF_DOCUMENT',
  BANK_FEED_FORMAT_UNKNOWN = 'BANK_FEED_FORMAT_UNKNOWN',
  BANK_FEED_OFX_INVALID = 'BANK_FEED_OFX_INVALID',
  BANK_FEED_CSV_MAPPING_INVALID = 'BANK_FEED_CSV_MAPPING_INVALID',
  BANK_FEED_CSV_ROW_INVALID = 'BANK_FEED_CSV_ROW_INVALID',
  BANK_FEED_IMPORT_CONFLICT = 'BANK_FEED_IMPORT_CONFLICT',
  BANK_FEED_LINE_NOT_FOUND = 'BANK_FEED_LINE_NOT_FOUND',
  BANK_FEED_LINE_NOT_IN_REVIEW = 'BANK_FEED_LINE_NOT_IN_REVIEW',
  BANK_FEED_LINE_ACCOUNT_INVALID = 'BANK_FEED_LINE_ACCOUNT_INVALID',
  BANK_FEED_SPLIT_TOTAL_MISMATCH = 'BANK_FEED_SPLIT_TOTAL_MISMATCH',
  BANK_FEED_SPLIT_LINE_INVALID = 'BANK_FEED_SPLIT_LINE_INVALID',
  BANK_FEED_TRANSFER_ACCOUNT_INVALID = 'BANK_FEED_TRANSFER_ACCOUNT_INVALID',
  BANK_FEED_POSTING_NOT_FOUND = 'BANK_FEED_POSTING_NOT_FOUND',
  BANK_FEED_POSTING_RECONCILED = 'BANK_FEED_POSTING_RECONCILED',
  BANK_FEED_POSTING_UNBALANCED = 'BANK_FEED_POSTING_UNBALANCED',
  BANK_FEED_RULE_NOT_FOUND = 'BANK_FEED_RULE_NOT_FOUND',
  BANK_FEED_RULE_SPLIT_INVALID = 'BANK_FEED_RULE_SPLIT_INVALID',
  BANK_FEED_NO_SUGGESTION = 'BANK_FEED_NO_SUGGESTION',
  BANK_FEED_ADJUSTMENT_INVALID = 'BANK_FEED_ADJUSTMENT_INVALID',
  BANK_FEED_RECONCILIATION_NOT_FOUND = 'BANK_FEED_RECONCILIATION_NOT_FOUND',
  BANK_FEED_NOTHING_TO_UNDO = 'BANK_FEED_NOTHING_TO_UNDO',
}

const MESSAGES: Record<BankFeedError, string> = {
  BANK_FEED_ACCOUNT_INVALID:
    'Choose an active bank, cash or credit card account.',
  BANK_FEED_CURRENCY_UNSUPPORTED:
    'Bank feeds are supported for accounts in the base currency only.',
  BANK_FEED_FILE_EMPTY: 'The file has no transactions.',
  BANK_FEED_FILE_TOO_LARGE: 'The file is larger than 5 MB.',
  BANK_FEED_MATCH_ALREADY_MATCHED:
    'That record is already matched to another bank transaction.',
  BANK_FEED_MATCH_ACCOUNT_MISMATCH:
    'A record can only match money in or out of the bank account it was recorded on.',
  BANK_FEED_MATCH_DUPLICATE: 'The same record is selected more than once.',
  BANK_FEED_MATCH_PAYMENT_OF_DOCUMENT:
    'Match either the invoice or bill, or a payment already applied to it, not both.',
  BANK_FEED_TOO_MANY_COLUMNS: 'The CSV file has more than 50 columns.',
  BANK_FEED_TOO_MANY_ROWS:
    'The file has more than 10,000 transactions. Split it into smaller date ranges.',
  BANK_FEED_FORMAT_UNKNOWN:
    'The file is not a CSV, OFX, QFX or QBO bank statement.',
  BANK_FEED_OFX_INVALID: 'The OFX file could not be read.',
  BANK_FEED_CSV_MAPPING_INVALID:
    'Map the date, description and amount columns of the CSV file.',
  BANK_FEED_CSV_ROW_INVALID: 'A row of the file has an invalid date or amount.',
  BANK_FEED_IMPORT_CONFLICT:
    'Another import of the same transactions ran at the same time. Try again.',
  BANK_FEED_LINE_NOT_FOUND: 'The bank transaction was not found.',
  BANK_FEED_LINE_NOT_IN_REVIEW:
    'The bank transaction is not in For review any more.',
  BANK_FEED_LINE_ACCOUNT_INVALID:
    'A category must be an active account other than the bank account, A/R or A/P.',
  BANK_FEED_SPLIT_TOTAL_MISMATCH:
    'The split lines must add up to the bank transaction amount.',
  BANK_FEED_SPLIT_LINE_INVALID:
    'Each split line needs a category and an amount other than zero.',
  BANK_FEED_TRANSFER_ACCOUNT_INVALID:
    'Transfer to a different balance sheet account (not A/R or A/P).',
  BANK_FEED_POSTING_NOT_FOUND: 'The bank feed transaction was not found.',
  BANK_FEED_POSTING_RECONCILED:
    'This transaction is in a completed reconciliation. Undo the reconciliation before undoing it.',
  BANK_FEED_POSTING_UNBALANCED: 'The journal does not balance.',
  BANK_FEED_RULE_NOT_FOUND: 'The bank rule was not found.',
  BANK_FEED_RULE_SPLIT_INVALID:
    'Rule splits need an account each and must total 100% (or leave one remainder line).',
  BANK_FEED_NO_SUGGESTION:
    'The bank transaction has no rule suggestion to accept.',
  BANK_FEED_ADJUSTMENT_INVALID:
    'Enter a service charge or interest amount with its account.',
  BANK_FEED_RECONCILIATION_NOT_FOUND:
    'The in-progress reconciliation was not found.',
  BANK_FEED_NOTHING_TO_UNDO:
    'The bank transaction is in For review, so there is nothing to undo.',
};

const NOT_FOUND = new Set<BankFeedError>([
  BankFeedError.BANK_FEED_LINE_NOT_FOUND,
  BankFeedError.BANK_FEED_POSTING_NOT_FOUND,
  BankFeedError.BANK_FEED_RULE_NOT_FOUND,
  BankFeedError.BANK_FEED_RECONCILIATION_NOT_FOUND,
]);

export const bankFeedError = (code: BankFeedError, payload?: any) =>
  new ServiceError(
    code,
    MESSAGES[code],
    payload,
    NOT_FOUND.has(code) ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST,
  );
