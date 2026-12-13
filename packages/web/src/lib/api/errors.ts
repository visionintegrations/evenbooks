/**
 * Engine error parsing. Two shapes reach the client:
 * - service errors: `{ errors: [{ type: 'INVOICE_NUMBER_NOT_UNIQUE', message, statusCode }] }`
 * - DTO validation (class-validator): `{ message: [{ property, constraints: { rule: text } }], statusCode: 400 }`
 *   (sometimes `message` is a plain string or a list of strings).
 * Both become an `ApiError` with a readable message and, where we know the field, per-field messages.
 */

export interface FieldErrors {
  [field: string]: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly codes: string[] = [],
    public readonly fieldErrors: FieldErrors = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Known engine error codes → field (form field name) + message in our own words. */
const KNOWN: Record<string, { field?: string; message: string }> = {
  INVOICE_NUMBER_NOT_UNIQUE: { field: 'invoiceNo', message: 'This invoice number is already used.' },
  SALE_INVOICE_NO_NOT_UNIQUE: { field: 'invoiceNo', message: 'This invoice number is already used.' },
  CUSTOMER_NOT_FOUND: { field: 'customerId', message: 'That customer no longer exists.' },
  CONTACT_NOT_FOUND: { field: 'customerId', message: 'That customer no longer exists.' },
  ITEMS_NOT_FOUND: { field: 'lines', message: 'A product or service on this invoice no longer exists.' },
  NOT_SELLABLE_ITEMS: {
    field: 'lines',
    message: 'A product or service on this invoice is not set up for sale.',
  },
  INVALID_PAYMENT_AMOUNT: {
    field: 'entries',
    message: 'A payment is larger than the invoice’s open balance.',
  },
  INVOICES_IDS_NOT_FOUND: { field: 'entries', message: 'An invoice in this payment no longer exists.' },
  INVOICES_NOT_DELIVERED_YET: {
    field: 'entries',
    message: 'An invoice in this payment has not been sent yet.',
  },
  DEPOSIT_ACCOUNT_NOT_FOUND: { field: 'depositAccountId', message: 'Choose an account to deposit to.' },
  DEPOSIT_ACCOUNT_INVALID_TYPE: {
    field: 'depositAccountId',
    message: 'Deposit to must be a bank or cash account.',
  },
  PAYMENT_RECEIVE_NO_EXISTS: { message: 'This payment number is already used.' },
  PAYMENT_TERM_NOT_FOUND: { field: 'termId', message: 'Those terms no longer exist.' },
  PAYMENT_TERM_INACTIVE: { field: 'termId', message: 'Those terms are inactive. Choose other terms.' },
  PAYMENT_TERMS_UNAVAILABLE: { field: 'termId', message: 'Terms are not available on this company yet.' },
  PARENT_CUSTOMER_NOT_FOUND: { field: 'parentId', message: 'The parent customer no longer exists.' },
  PARENT_CUSTOMER_SELF: { field: 'parentId', message: 'A customer can’t be its own parent.' },
  PARENT_CUSTOMER_CYCLE: {
    field: 'parentId',
    message: 'That parent is already one of this customer’s sub-customers.',
  },
  SUB_CUSTOMER_DEPTH_EXCEEDED: { field: 'parentId', message: 'Sub-customers can only go four levels deep.' },
  SUB_CUSTOMER_CURRENCY_MISMATCH: {
    field: 'parentId',
    message: 'A sub-customer must use the same currency as its parent.',
  },
  TAX_EXEMPT_REASON_REQUIRED: { field: 'taxExemptReason', message: 'Choose a tax-exempt reason.' },
  CUSTOMER_HAS_SUB_CUSTOMERS: { message: 'This customer has sub-customers. Move or delete them first.' },
  TRANSACTIONS_DATE_LOCKED: { message: 'The books are closed for this date.' },
  // Expenses, bills, bill payments (design/m3-expenses-bills-coa.md).
  payment_account_not_found: { field: 'paymentAccountId', message: 'That payment account no longer exists.' },
  payment_account_has_invalid_type: {
    field: 'paymentAccountId',
    message: 'Pay from a bank, cash or credit card account.',
  },
  expenses_account_has_invalid_type: { field: 'lines', message: 'Each category must be an expense account.' },
  some_expenses_not_found: { field: 'lines', message: 'A category on this expense no longer exists.' },
  total_amount_equals_zero: { field: 'lines', message: 'The total must be more than zero.' },
  BILL_NUMBER_EXISTS: { field: 'billNo', message: 'This bill number is already used.' },
  VENDOR_NOT_FOUND: { field: 'vendorId', message: 'That vendor no longer exists.' },
  BILL_ITEMS_NOT_FOUND: { field: 'lines', message: 'A product or service on this bill no longer exists.' },
  NOT_PURCHASABLE_ITEMS: {
    field: 'lines',
    message: 'A product or service on this bill is not set up for purchasing.',
  },
  ENTRIES_ACCOUNT_REQUIRED: { field: 'lines', message: 'Choose a category on every category line.' },
  ENTRIES_ITEM_OR_DESCRIPTION_REQUIRED: {
    field: 'lines',
    message: 'Each line needs a product or a category.',
  },
  PAYMENT_ACCOUNT_NOT_CURRENT_ASSET_TYPE: {
    field: 'paymentAccountId',
    message: 'Pay bills from a bank or cash account.',
  },
  INVALID_BILL_PAYMENT_AMOUNT: { message: 'A payment is more than the bill’s open balance.' },
  BILLS_NOT_OPENED_YET: { message: 'A selected bill has not been posted yet.' },
  // Chart of accounts.
  account_name_not_unqiue: { field: 'name', message: 'Another account already uses this name.' },
  account_code_not_unique: { field: 'code', message: 'Another account already uses this number.' },
  parent_has_different_type: {
    field: 'parentId',
    message: 'A sub-account must have the same account type as its parent.',
  },
  parent_account_not_found: { field: 'parentId', message: 'The parent account no longer exists.' },
  PARENT_ACCOUNT_EXCEEDED_THE_DEPTH_LEVEL: {
    field: 'parentId',
    message: 'Sub-accounts can’t go any deeper.',
  },
  account_type_not_allowed_to_changed: {
    field: 'accountType',
    message: 'An account’s type can’t be changed.',
  },
  account_predefined: { message: 'This is a built-in account and can’t be changed that way.' },
  ACCOUNT_DETAIL_TYPE_NOT_FOUND: { field: 'detailType', message: 'Choose a detail type from the list.' },
  ACCOUNT_DETAIL_TYPE_NOT_ALLOWED: {
    field: 'detailType',
    message: 'That detail type doesn’t belong to this account type.',
  },
};

/** DTO property (engine, camelCase) → form field, where they differ. */
const PROPERTY_FIELD: Record<string, string> = {
  displayName: 'displayName',
  invoiceNo: 'invoiceNo',
  invoiceDate: 'invoiceDate',
  dueDate: 'dueDate',
  customerId: 'customerId',
  entries: 'lines',
  referenceNo: 'poNumber',
  email: 'email',
  paymentDate: 'paymentDate',
  amount: 'amount',
  depositAccountId: 'depositAccountId',
  creditLimit: 'creditLimit',
  paymentAccountId: 'paymentAccountId',
  categories: 'lines',
  billNumber: 'billNo',
  vendorId: 'vendorId',
  name: 'name',
  code: 'code',
  parentAccountId: 'parentId',
  detailType: 'detailType',
};

interface ServiceErrorItem {
  type?: string;
  message?: string | null;
}
interface ValidationItem {
  property?: string;
  constraints?: Record<string, string>;
  children?: ValidationItem[];
}

const humanise = (code: string) =>
  code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ').replace(/\.$/, '') + '.';

function flattenValidation(items: ValidationItem[], prefix = ''): { property: string; text: string }[] {
  return items.flatMap((i) => {
    const property = prefix ? `${prefix}.${i.property ?? ''}` : (i.property ?? '');
    const own = Object.values(i.constraints ?? {}).map((text) => ({ property, text }));
    return [...own, ...flattenValidation(i.children ?? [], property)];
  });
}

export function parseApiError(status: number, body: unknown): ApiError {
  const b = (body ?? {}) as { errors?: ServiceErrorItem[]; message?: unknown };
  const fieldErrors: FieldErrors = {};

  if (Array.isArray(b.errors) && b.errors.length) {
    const codes = b.errors.map((e) => e.type ?? '').filter(Boolean);
    const messages = b.errors.map((e) => {
      const known = e.type ? KNOWN[e.type] : undefined;
      const text = known?.message ?? e.message ?? (e.type ? humanise(e.type) : 'Something went wrong.');
      if (known?.field && !fieldErrors[known.field]) fieldErrors[known.field] = text;
      return text;
    });
    return new ApiError(messages.join(' '), status, codes, fieldErrors);
  }

  if (Array.isArray(b.message)) {
    const flat = b.message.every((m) => typeof m === 'string')
      ? (b.message as string[]).map((text) => ({ property: '', text }))
      : flattenValidation(b.message as ValidationItem[]);
    for (const { property, text } of flat) {
      const root = property.split('.')[0] ?? '';
      const field = PROPERTY_FIELD[root];
      if (field && !fieldErrors[field]) fieldErrors[field] = text;
    }
    const message = flat.length
      ? `Check these fields: ${flat.map((f) => f.text).join('; ')}.`
      : 'Check the form.';
    return new ApiError(message, status, [], fieldErrors);
  }

  if (typeof b.message === 'string' && b.message) return new ApiError(b.message, status);
  if (status === 403) return new ApiError('You don’t have permission to do that.', status);
  if (status >= 500) return new ApiError(`The server had a problem (HTTP ${status}). Try again.`, status);
  return new ApiError(`Request failed (HTTP ${status}).`, status);
}

/** Readable message for anything a mutation/query can throw. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof TypeError) return 'Can’t reach the server. Check your connection and try again.';
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
