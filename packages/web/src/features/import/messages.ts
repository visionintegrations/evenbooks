/**
 * Engine error code -> message, in our own words (design m1-import-web.md, "Error code -> message"). Unknown
 * codes fall back to the engine's message, then a generic line.
 */
import { ApiError } from '@/lib/api/errors';
import { QboImportError } from '@/data/engine/qboImport';
import type { ImportStep, QboRowError } from './types';

export const GENERIC_ERROR = 'Something went wrong while reading the file. Try again.';
export const FORBIDDEN_ERROR = "Your role doesn't allow this import.";
export const PARTIAL_FAILURE =
  'Some rows may already be saved. Re-running the same file is safe: it updates those rows instead of adding them again.';

/** File-level codes (response `errors[0].type`). */
export const FILE_MESSAGES = {
  IMPORT_FILE_REQUIRED: 'Choose a file to upload.',
  IMPORT_FILE_INVALID:
    "We couldn't read this file. Save it from QuickBooks Online as CSV or Excel and try again.",
  IMPORT_FILE_TOO_LARGE: 'This file is larger than 10 MB. Split it into smaller files.',
  IMPORT_COLUMNS_MISSING: 'This file is missing a required column.',
  IMPORT_RESOURCE_UNKNOWN: "That data type can't be imported.",
  IMPORT_SOURCE_INVALID: 'The import source must be "qbo" or start with "qbo-".',
  IMPORT_VALIDATION_FAILED: 'Some rows changed since you checked the file. Review them and import again.',
  CONVERSION_DATE_REQUIRED: 'Enter a valid conversion date.',
  CONVERSION_DATE_INVALID: 'Enter a valid conversion date.',
  SALES_TAX_FEATURE_NOT_ENABLED:
    'Sales tax is turned off. Turn it on in Settings before importing tax rates.',
  OPENING_BALANCE_EQUITY_NOT_FOUND:
    'The Opening Balance Equity account is missing. Import the chart of accounts first.',
} as const satisfies Record<string, string>;

const fileMessage = (code: string): string | undefined => (FILE_MESSAGES as Record<string, string>)[code];

const TOO_LARGE_BY_LIMIT: Record<string, string> = {
  bytes: 'This file is larger than 10 MB. Split it into smaller files.',
  uncompressed: 'This Excel file expands past 100 MB. Save it as CSV or split it into smaller files.',
  rows: 'This file has more than 50,000 rows; split it into smaller files.',
  columns: 'This file has more than 200 columns. Export only the list or report columns and try again.',
};

/** The first quoted name in an engine message (`Parent account "Assets:Bank" was not found.`). */
function quoted(message: string | undefined): string | null {
  const m = /["“]([^"”]+)["”]/.exec(message ?? '');
  return m?.[1] ?? null;
}

const named = (prefix: string, rest: string) => (e: QboRowError) => {
  const name = quoted(e.message);
  return name ? `${prefix} “${name}” ${rest}` : `${prefix} ${rest}`;
};

const couldNotSave = (e: QboRowError) => `Couldn't be saved: ${e.message || 'the engine refused this row.'}`;

/** G38 transaction lines: keep the engine's "Row N:" prefix so a multi-row transaction points at the line. */
const atRow = (text: string | ((e: QboRowError) => string)) => (e: QboRowError) => {
  const row = /^Row (\d+):/.exec(e.message ?? '')?.[1];
  const body = typeof text === 'function' ? text(e) : text;
  return row ? `Row ${row}: ${body}` : body;
};

/** Row-level codes (`errors[].code`). */
export const ROW_MESSAGES: Record<string, string | ((e: QboRowError) => string)> = {
  NAME_REQUIRED: 'Name is empty',
  NUMBER_REQUIRED: 'No. is empty',
  DUPLICATE_ROW: 'Appears more than once in this file',
  PARENT_NOT_FOUND: named('Parent', "isn't in Evenbooks or earlier in the file"),
  PARENT_INVALID: "Parent can't be used for this record",
  PARENT_TYPE_MISMATCH: "Parent can't be used for this record",
  SUB_CUSTOMER_DEPTH_EXCEEDED: 'Sub-customers go at most four levels deep',
  ACCOUNT_NOT_FOUND: named('Account', 'not found; import the chart of accounts first'),
  ACCOUNT_TYPE_UNKNOWN: "Account type isn't recognised or clashes with the existing account",
  ACCOUNT_TYPE_INVALID: "Account type isn't recognised or clashes with the existing account",
  ACCOUNT_TYPE_CONFLICT: "Account type isn't recognised or clashes with the existing account",
  ACCOUNT_NAME_INVALID: 'Account names need at least 3 characters',
  ACCOUNT_CODE_INVALID: 'Account numbers are 3 to 6 characters',
  ACCOUNT_NAME_EXISTS: 'Another account already uses this name',
  ACCOUNT_CODE_EXISTS: 'Another account already uses this number',
  DUPLICATE_ACCOUNT: 'Another account already uses this name or number',
  TERMS_NOT_FOUND: 'Terms not recognised',
  EMAIL_INVALID: "Email isn't valid",
  CURRENCY_NOT_SUPPORTED: (e) => e.message || 'Only the home currency can be imported',
  ITEM_TYPE_UNSUPPORTED: "Item type can't be imported",
  INCOME_ACCOUNT_REQUIRED: 'Needs an income account',
  EXPENSE_ACCOUNT_REQUIRED: 'Needs an expense account',
  CUSTOMER_NOT_FOUND: 'Customer or vendor not found; import them first',
  CONTACT_REQUIRED: 'Customer or vendor not found; import them first',
  INVOICE_NUMBER_EXISTS: "This number is already used by a document that wasn't imported",
  BILL_NUMBER_EXISTS: "This number is already used by a document that wasn't imported",
  DUPLICATE_NUMBER: "This number is already used by a document that wasn't imported",
  AMOUNT_INVALID: atRow("Amount isn't a valid positive number with at most 2 decimals"),
  OPEN_BALANCE_INVALID: "Amount isn't a valid positive number",
  OPEN_BALANCE_EXCEEDS_AMOUNT: 'Open balance is more than the amount',
  DATE_INVALID: "Date isn't valid",
  DATE_AFTER_CONVERSION: 'Dated after the conversion date',
  UNSUPPORTED_TRANSACTION_TYPE: "This transaction type isn't imported in this step",
  IMPORT_ROW_FAILED: couldNotSave,
  // G38 transaction imports (design m8-g38-import.md)
  LINE_WITHOUT_TRANSACTION: atRow('A line with no number or date has no transaction above it'),
  HEADER_CONFLICT: atRow('Lines of one transaction disagree on this value; they must match the first line'),
  LINE_DEBIT_CREDIT: atRow('Each line needs either a debit or a credit, and it must be positive'),
  CONTACT_AMBIGUOUS: atRow('This name is both a customer and a vendor; rename one first'),
  CONTACT_NOT_FOUND: atRow(named('Customer or vendor', 'not found; import them first')),
  JOURNAL_TOO_FEW_LINES: 'A journal entry needs at least two lines',
  JOURNAL_UNBALANCED: (e) => {
    const m = /Debits ([\d.]+) and credits ([\d.]+)/.exec(e.message ?? '');
    return m ? `Debits (${m[1]}) and credits (${m[2]}) must be equal` : 'Debits and credits must be equal';
  },
  PAYMENT_ACCOUNT_NOT_FOUND: named('Payment account', 'not found; import the chart of accounts first'),
  PAYMENT_ACCOUNT_INVALID: (e) =>
    /cannot pay this payment/.test(e.message ?? '')
      ? 'Bill payments are paid from a bank, cash or other current asset account'
      : 'Expenses are paid from a bank, cash, credit card or asset account',
  PAYEE_NOT_FOUND: named('Vendor', 'not found; import vendors first'),
  DEPOSIT_ACCOUNT_NOT_FOUND: named('Deposit account', 'not found; import the chart of accounts first'),
  DEPOSIT_ACCOUNT_INVALID: 'Deposit to must be a bank, cash or other current asset account',
  ITEM_NOT_FOUND: atRow(named('Product or service', 'not found; import products and services first')),
  ITEM_NOT_SELLABLE: atRow("This product or service isn't set up to be sold"),
  QUANTITY_INVALID: atRow('Quantity must be a positive number with at most 4 decimals'),
  LINE_AMOUNT_NOT_EXACT: atRow("Quantity × rate doesn't come to whole cents; give the rate"),
  LINE_AMOUNT_MISMATCH: atRow("Amount doesn't equal quantity × rate"),
  LINE_AMOUNT_REQUIRED: atRow('Give a rate or an amount'),
  TOTAL_NOT_POSITIVE: 'The total must be more than zero',
  CONTACT_TYPE_MISMATCH: atRow('A/R lines need a customer and A/P lines need a vendor'),
  ACCOUNT_INACTIVE: named('Account', 'is inactive; make it active first'),
  ITEM_INACTIVE: named('Product or service', 'is inactive; make it active first'),
  AMOUNT_TOO_LARGE: atRow('This amount is too large to import exactly'),
  NUMBER_RESERVED: 'This journal number is kept for the opening-balance journal; use another one',
  DUPLICATE_KEY:
    'Another transaction in this file has the same date, payee, account and total; give each a Ref no.',
  DOCUMENT_NUMBER_EXISTS: "This number is already used by a document that wasn't imported",
  PARENT_NOT_COMMITTED: couldNotSave,
  // G38 slice 2 (design m8-g38-import.md, "Slice 2")
  VENDOR_NOT_FOUND: named('Vendor', 'not found; import vendors first'),
  ITEM_NOT_PURCHASABLE: atRow("This product or service isn't set up to be purchased"),
  INVOICE_NOT_FOUND: atRow(named('Invoice', 'not found; import open invoices first')),
  INVOICE_CUSTOMER_MISMATCH: atRow('This invoice belongs to another customer'),
  INVOICE_NOT_DELIVERED: atRow('This invoice is a draft; send or mark it sent first'),
  INVOICE_REQUIRED: atRow('Name the invoice this credit applies to'),
  BILL_NOT_FOUND: atRow(named('Bill', 'not found for this vendor; import unpaid bills first')),
  BILL_NOT_OPEN: atRow('This bill is a draft; open it first'),
  BILL_REQUIRED: atRow('Name the bill this credit applies to'),
  DUPLICATE_APPLICATION: atRow('The same invoice or bill appears twice in this payment; use one row'),
  PAYMENT_EXCEEDS_BALANCE: atRow((e) => {
    const m = /still open on (?:invoice|bill) .*$/.exec(e.message ?? '');
    return m ? `More than the amount ${m[0].replace(/\.$/, '')}` : 'More than the invoice or bill still owes';
  }),
  TAX_RATE_NOT_FOUND: atRow(named('Tax code', 'not found or inactive; import tax rates first')),
  TAX_RATE_DIFFERS: 'This tax rate already exists with a different rate; change it in Settings',
  RATE_INVALID: 'Rate must be a percentage from 0 to 100 with at most 4 decimals',
  CLASS_NOT_FOUND: atRow(named('Class', 'not found; add it to your classes first')),
  LOCATION_NOT_FOUND: atRow(named('Location', 'not found; add it to your locations first')),
  // G38 slice 3 (design m8-g38-import.md, "Slice 3")
  PAYMENT_TOTAL_TOO_SMALL: 'Total amount is less than the amounts on its lines',
  PAYMENT_APPLIED_SINCE_IMPORT:
    'This payment was applied in Evenbooks after it was imported; leave it out of the file or name that invoice or bill too',
  CREDIT_EXCEEDS_TOTAL: 'The amounts applied are more than the credit total',
  CREDIT_EXCEEDS_BALANCE: atRow((e) => {
    const m = /still open on (?:invoice|bill) .*$/.exec(e.message ?? '');
    return m ? `More than the amount ${m[0].replace(/\.$/, '')}` : 'More than the invoice or bill still owes';
  }),
  CREDIT_APPLICATION_CHANGED: atRow(
    'This credit already applies a different amount here; change it in Evenbooks',
  ),
  CREDIT_APPLY_FAILED: (e) => e.message || 'The credit was imported but not applied',
  DISCOUNT_INVALID: 'Discount must be an amount, or a percentage from 0 to 100',
  DISCOUNT_EXCEEDS_SUBTOTAL: 'Discount is more than the subtotal',
  DISCOUNT_WITH_TAX: "A discount can't be imported on a taxed document yet; import it without one of them",
  // G38 slice 4 (design m8-g38-import.md, "Slice 4")
  CURRENCY_MISMATCH: (e) => {
    const given = e.details?.currencyCode;
    const allowed = Array.isArray(e.details?.allowed) ? (e.details?.allowed as string[]).join(' or ') : '';
    return given && allowed
      ? `${String(given)} doesn't match; use ${allowed}`
      : e.message || "The currency doesn't match the customer or vendor";
  },
  EXCHANGE_RATE_REQUIRED: (e) =>
    e.message ||
    'No exchange rate is stored for this date; add an Exchange rate column or store a rate first',
  INVALID_EXCHANGE_RATE: 'Exchange rate must be a number greater than 0 with at most 9 decimals',
  EXCHANGE_GAIN_LOSS_ACCOUNT_MISSING:
    'The Exchange Gain or Loss account is missing; restore it in the chart of accounts first',
};

/** A row error in our words, with the column name when the engine gives one. */
export function rowErrorText(e: QboRowError, fieldLabel?: (field: string) => string | undefined): string {
  const entry = ROW_MESSAGES[e.code];
  const text = typeof entry === 'function' ? entry(e) : (entry ?? (e.message || 'This row has a problem'));
  if (!e.field) return text;
  const label = fieldLabel?.(e.field) ?? e.field;
  return `${label}: ${text}`;
}

function payloadOf(err: QboImportError): Record<string, unknown> {
  return err.payload && typeof err.payload === 'object' ? (err.payload as Record<string, unknown>) : {};
}

/** A file-level error (dry run or commit) in our words. `step` words the missing-columns message. */
export function fileErrorText(err: unknown, step?: ImportStep): string {
  if (err instanceof ApiError && err.status === 403) return FORBIDDEN_ERROR;
  if (err instanceof QboImportError && err.code) {
    if (err.code === 'IMPORT_FILE_TOO_LARGE') {
      const limit = payloadOf(err).limit;
      return (typeof limit === 'string' && TOO_LARGE_BY_LIMIT[limit]) || FILE_MESSAGES.IMPORT_FILE_TOO_LARGE;
    }
    if (err.code === 'IMPORT_COLUMNS_MISSING') {
      const missing = payloadOf(err).missing;
      const fields = Array.isArray(missing) ? missing.map(String) : [];
      const labels = fields.map((f) => step?.fields.find((x) => x.field === f)?.label ?? f);
      const hint = step ? step.exportHint : 'right QuickBooks Online list';
      return labels.length
        ? `This file has no ${labels.join(', ')} column. Check you exported the ${hint}.`
        : FILE_MESSAGES.IMPORT_COLUMNS_MISSING;
    }
    const known = fileMessage(err.code);
    if (known) return known;
  }
  if (err instanceof Error && err.message) return err.message;
  return GENERIC_ERROR;
}
