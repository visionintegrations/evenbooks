import { fxError } from './fx.errors';

/**
 * Evenbooks M8-FX: which API requests the FX request check looks at.
 * Paths are Nest route patterns without the global `/api` prefix.
 */
export interface DocumentRule {
  kind: 'document';
  contactKey: 'customerId' | 'vendorId';
  dateKey: string;
  /** Tenant table of the document (edits keep its stored rate, R5). */
  table: string;
  /**
   * Route param holding the document id on an edit route, as the upstream
   * controller names it (`PUT bill-payments/:billPaymentId`). Default `id`.
   */
  idParam?: string;
  /** Payments (slice 3): the account and the settled documents must fit the contact's currency. */
  payment?: PaymentCurrencyRule;
  /** Only the create route (`POST <prefix>`) is checked; `<prefix>/:id` is not an edit of the document. */
  createOnly?: boolean;
}
export interface PaymentCurrencyRule {
  /** Deposit / payment / refund account: home or the contact's currency. */
  accountKey: 'depositAccountId' | 'paymentAccountId' | 'refundAccountId';
  /** Entry key of the settled document, and its table: the contact's currency only. */
  docKey?: 'invoiceId' | 'billId';
  docTable?: 'sales_invoices' | 'bills';
  /**
   * The account must also be a valid refund account (bank, cash, credit card).
   * One that is not is left to the refund account check, which reports
   * REFUND_ACCOUNT_INVALID; only a valid one is held to the currency rule.
   */
  refundAccount?: boolean;
}
/**
 * fx-3b: an expense or check. Its currency comes from the request, the
 * payment account or the payee; the rate is the one for the payment date.
 */
export interface ExpenseRule {
  kind: 'expense';
  /** Route param of the expense id on an edit route. */
  idParam?: string;
}
export interface CurrencyOwnerRule {
  kind: 'contact' | 'account';
}
export interface ForeignUnsupportedRule {
  kind: 'foreign-unsupported';
}
/** Refund of a credit note / vendor credit: refused while the credit is foreign (1b). */
export interface ForeignCreditRefundRule {
  kind: 'foreign-credit-refund';
}
/** Evenbooks receive payment / pay bills with credits: the payment(s) inside get the document rules. */
export interface PaymentBundleRule {
  kind: 'payment-bundle';
  /** Body key holding one payment (object) or several (array). */
  bodyKey: 'payment' | 'payments';
  /** DOCUMENT_ROUTES key whose rule each payment gets. */
  documentRoute: 'payments-received' | 'bill-payments';
}
export type FxRouteRule =
  | ExpenseRule
  | PaymentBundleRule
  | DocumentRule
  | CurrencyOwnerRule
  | ForeignUnsupportedRule
  | ForeignCreditRefundRule;

/**
 * Credit refunds: upstream posts the refund amount unconverted (no exchange
 * rate), so a foreign credit's refund would book foreign as home. Refused
 * until refunds are converted (follow-up). Route -> credit table and id param.
 */
export const CREDIT_REFUND_ROUTES: Record<
  string,
  { table: string; param: string }
> = {
  'credit-notes/:creditNoteId/refunds': {
    table: 'credit_notes',
    param: 'creditNoteId',
  },
  'vendor-credits/:vendorCreditId/refund': {
    table: 'vendor_credits',
    param: 'vendorCreditId',
  },
};

/** Foreign-capable sales/purchase documents and payments (R5). */
export const DOCUMENT_ROUTES: Record<string, Omit<DocumentRule, 'kind'>> = {
  'sale-invoices': {
    contactKey: 'customerId',
    dateKey: 'invoiceDate',
    table: 'sales_invoices',
  },
  'sale-estimates': {
    contactKey: 'customerId',
    dateKey: 'estimateDate',
    table: 'sales_estimates',
  },
  'sale-receipts': {
    contactKey: 'customerId',
    dateKey: 'receiptDate',
    table: 'sales_receipts',
  },
  'credit-notes': {
    contactKey: 'customerId',
    dateKey: 'creditNoteDate',
    table: 'credit_notes',
  },
  'payments-received': {
    contactKey: 'customerId',
    dateKey: 'paymentDate',
    table: 'payment_receives',
    payment: {
      accountKey: 'depositAccountId',
      docKey: 'invoiceId',
      docTable: 'sales_invoices',
    },
  },
  bills: { contactKey: 'vendorId', dateKey: 'billDate', table: 'bills' },
  'bill-payments': {
    contactKey: 'vendorId',
    dateKey: 'paymentDate',
    table: 'bills_payments',
    payment: {
      accountKey: 'paymentAccountId',
      docKey: 'billId',
      docTable: 'bills',
    },
  },
  'vendor-credits': {
    contactKey: 'vendorId',
    dateKey: 'vendorCreditDate',
    table: 'vendor_credits',
  },
  // Evenbooks flows that create the same documents.
  'ob/sale-invoices': {
    contactKey: 'customerId',
    dateKey: 'invoiceDate',
    table: 'sales_invoices',
  },
  'ob/bills': { contactKey: 'vendorId', dateKey: 'billDate', table: 'bills' },
  'ob/purchase-orders': {
    contactKey: 'vendorId',
    dateKey: 'poDate',
    table: 'ob_purchase_orders',
  },
  // fx-3b: a refund receipt creates a credit note and refunds it from this account.
  'ob/refund-receipts': {
    contactKey: 'customerId',
    dateKey: 'creditNoteDate',
    table: 'credit_notes',
    createOnly: true,
    payment: { accountKey: 'refundAccountId', refundAccount: true },
  },
};

/** fx-3b: expenses and checks (upstream, and the Evenbooks route with purchase order lines). */
export const EXPENSE_ROUTES = ['expenses', 'ob/expenses'];
/** Table of the expenses the expense routes edit. */
export const EXPENSE_TABLE = 'expenses_transactions';

/** Slice 3: Evenbooks receive payment / pay bills (with credits). */
export const PAYMENT_BUNDLE_ROUTES: Record<
  string,
  Omit<PaymentBundleRule, 'kind'>
> = {
  'ob/receive-payment': {
    bodyKey: 'payment',
    documentRoute: 'payments-received',
  },
  'ob/pay-bills': { bodyKey: 'payments', documentRoute: 'bill-payments' },
};

/** Contacts and accounts that may carry a currency (R6: rejected while multi-currency is off). */
export const CURRENCY_OWNER_ROUTES: Record<string, 'contact' | 'account'> = {
  customers: 'contact',
  vendors: 'contact',
  'ob/customers': 'contact',
  'ob/vendors': 'contact',
  accounts: 'account',
};

/**
 * Evenbooks flows that post at rate 1 and cannot convert yet (R7). Slice 3
 * converted transfers (R9) and bank deposits, fx-3b expenses and checks; sales
 * tax filing stays in the home currency, so its payments and adjustments keep
 * refusing foreign accounts.
 */
export const FOREIGN_UNSUPPORTED_PREFIXES = [
  'ob/undeposited-funds',
  'ob/bank-feed',
  'ob/credit-card-credits',
  'ob/customer-deposits',
  'ob/customer-deposit-allocations',
  'ob/sales-tax',
];

/**
 * Evenbooks M8-FX: recurring transaction types that are foreign-capable
 * documents. Each run resolves the rate at the generated document's date.
 * The other types (expense, journal entry, transfer) are refused when they
 * touch a foreign account or contact.
 */
export const RECURRING_DOCUMENT_TYPES: Record<
  string,
  Omit<DocumentRule, 'kind'>
> = {
  invoice: DOCUMENT_ROUTES['sale-invoices'],
  sales_receipt: DOCUMENT_ROUTES['sale-receipts'],
  estimate: DOCUMENT_ROUTES['sale-estimates'],
  credit_memo: DOCUMENT_ROUTES['credit-notes'],
  bill: DOCUMENT_ROUTES['bills'],
  vendor_credit: DOCUMENT_ROUTES['vendor-credits'],
};

const MUTATING = new Set(['POST', 'PUT', 'PATCH']);

export const normalizeRoutePath = (path: string): string =>
  String(path || '')
    .replace(/^\/+/, '')
    .replace(/^api\//, '')
    .replace(/\/+$/, '');

/**
 * The id param name when `path` is `<prefix>/:<param>` (an edit route),
 * whatever the upstream controller calls it (`:id`, `:billPaymentId`).
 */
const editParam = (path: string, prefix: string): string | null => {
  if (!path.startsWith(`${prefix}/:`)) return null;
  const param = path.slice(prefix.length + 2);
  return /^\w+$/.test(param) ? param : null;
};

/** The rule for a request, or null when the FX check does not apply. */
export const matchFxRoute = (
  method: string,
  routePath: string,
): FxRouteRule | null => {
  if (!MUTATING.has(String(method).toUpperCase())) return null;
  const path = normalizeRoutePath(routePath);

  for (const [prefix, rule] of Object.entries(DOCUMENT_ROUTES)) {
    if (path === prefix) return { kind: 'document', ...rule };
    const idParam = rule.createOnly ? null : editParam(path, prefix);
    if (idParam) return { kind: 'document', ...rule, idParam };
  }
  for (const prefix of EXPENSE_ROUTES) {
    if (path === prefix) return { kind: 'expense' };
    const idParam = editParam(path, prefix);
    if (idParam) return { kind: 'expense', idParam };
  }
  if (PAYMENT_BUNDLE_ROUTES[path]) {
    return { kind: 'payment-bundle', ...PAYMENT_BUNDLE_ROUTES[path] };
  }
  if (CREDIT_REFUND_ROUTES[path]) return { kind: 'foreign-credit-refund' };
  for (const [prefix, kind] of Object.entries(CURRENCY_OWNER_ROUTES)) {
    if (path === prefix || editParam(path, prefix)) return { kind };
  }
  if (
    FOREIGN_UNSUPPORTED_PREFIXES.some(
      (p) => path === p || path.startsWith(`${p}/`),
    )
  ) {
    return { kind: 'foreign-unsupported' };
  }
  return null;
};

/** `payment_account_id`, `payment-account-id` and `paymentAccountId` are one key. */
const squash = (key: string) => key.replace(/[_-]/g, '').toLowerCase();

/** Reads a body field in camelCase or snake_case. */
export const readField = (body: any, camelKey: string): unknown => {
  if (!body || typeof body !== 'object') return undefined;
  const target = squash(camelKey);
  const key = Object.keys(body).find((k) => squash(k) === target);
  return key === undefined ? undefined : body[key];
};

/**
 * Reads a checked field and refuses a body that carries it under more than
 * one alias (e.g. `depositAccountId` and `deposit_account_id`): the check
 * and the posting service must read the same value. AMBIGUOUS_FIELD (400).
 */
export const readSingleField = (body: any, camelKey: string): unknown => {
  if (!body || typeof body !== 'object') return undefined;
  const target = squash(camelKey);
  const keys = Object.keys(body).filter((k) => squash(k) === target);
  if (keys.length > 1) {
    throw fxError(
      'AMBIGUOUS_FIELD',
      `Send ${camelKey.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)} once.`,
      { fields: keys },
    );
  }
  return keys.length ? body[keys[0]] : undefined;
};

/** Writes a body field in the style (camel or snake) the body already uses. */
export const writeField = (body: any, camelKey: string, value: unknown) => {
  const existing = Object.keys(body).find(
    (k) => squash(k) === squash(camelKey),
  );
  if (existing) {
    body[existing] = value;
    return;
  }
  const snake = Object.keys(body).some((k) => k.includes('_'));
  const key = snake
    ? camelKey.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
    : camelKey;
  body[key] = value;
};

const CONTACT_KEYS = new Set([
  'customerid',
  'vendorid',
  'contactid',
  'payeeid',
]);

/** An id field holds a number, a string or nothing; never a list, object or boolean. */
const isScalarId = (value: unknown) =>
  value === undefined ||
  value === null ||
  typeof value === 'number' ||
  typeof value === 'string';

/**
 * Every account id and contact id referenced anywhere in a request body or
 * params. An id field holding a list, object or boolean is refused
 * (INVALID_ID_FIELD, 400).
 */
export const collectReferencedIds = (
  ...sources: unknown[]
): { accountIds: number[]; contactIds: number[] } => {
  const accountIds = new Set<number>();
  const contactIds = new Set<number>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      node.forEach((n) => visit(n, depth + 1));
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      const k = squash(key);
      const idKey = k.endsWith('accountid') || CONTACT_KEYS.has(k);
      if (idKey && !isScalarId(value)) {
        // The DTO's @ToNumber() turns `[5]` or `true` into an id the check would not see.
        throw fxError('INVALID_ID_FIELD', `${key} must be a single id.`, {
          field: key,
        });
      }
      const id = Number(value);
      const isId =
        (typeof value === 'number' || typeof value === 'string') &&
        Number.isInteger(id) &&
        id > 0;
      if (isId && k.endsWith('accountid')) accountIds.add(id);
      else if (isId && CONTACT_KEYS.has(k)) contactIds.add(id);
      else if (!idKey) visit(value, depth + 1);
    }
  };
  sources.forEach((s) => visit(s, 0));
  return { accountIds: [...accountIds], contactIds: [...contactIds] };
};
