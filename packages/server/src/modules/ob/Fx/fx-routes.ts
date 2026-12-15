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
}
export interface CurrencyOwnerRule {
  kind: 'contact' | 'account';
}
export interface ForeignUnsupportedRule {
  kind: 'foreign-unsupported';
}
export type FxRouteRule =
  | DocumentRule
  | CurrencyOwnerRule
  | ForeignUnsupportedRule;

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
  },
  bills: { contactKey: 'vendorId', dateKey: 'billDate', table: 'bills' },
  'bill-payments': {
    contactKey: 'vendorId',
    dateKey: 'paymentDate',
    table: 'bills_payments',
  },
  'vendor-credits': {
    contactKey: 'vendorId',
    dateKey: 'vendorCreditDate',
    table: 'vendor_credits',
  },
};

/** Contacts and accounts that may carry a currency (R6: rejected while multi-currency is off). */
export const CURRENCY_OWNER_ROUTES: Record<string, 'contact' | 'account'> = {
  customers: 'contact',
  vendors: 'contact',
  'ob/customers': 'contact',
  'ob/vendors': 'contact',
  accounts: 'account',
};

/** Evenbooks flows that post at rate 1 and cannot convert yet (R7). */
export const FOREIGN_UNSUPPORTED_PREFIXES = [
  'ob/bank-deposits',
  'ob/undeposited-funds',
  'ob/bank-feed',
  'ob/credit-card-credits',
  'ob/customer-deposits',
  'ob/customer-deposit-allocations',
  'ob/sales-tax',
  'ob/transfers',
];

const MUTATING = new Set(['POST', 'PUT', 'PATCH']);

export const normalizeRoutePath = (path: string): string =>
  String(path || '')
    .replace(/^\/+/, '')
    .replace(/^api\//, '')
    .replace(/\/+$/, '');

/** The rule for a request, or null when the FX check does not apply. */
export const matchFxRoute = (
  method: string,
  routePath: string,
): FxRouteRule | null => {
  if (!MUTATING.has(String(method).toUpperCase())) return null;
  const path = normalizeRoutePath(routePath);

  for (const [prefix, rule] of Object.entries(DOCUMENT_ROUTES)) {
    if (path === prefix || path === `${prefix}/:id`) {
      return { kind: 'document', ...rule };
    }
  }
  for (const [prefix, kind] of Object.entries(CURRENCY_OWNER_ROUTES)) {
    if (path === prefix || path === `${prefix}/:id`) return { kind };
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

const squash = (key: string) => key.replace(/_/g, '').toLowerCase();

/** Reads a body field in camelCase or snake_case. */
export const readField = (body: any, camelKey: string): unknown => {
  if (!body || typeof body !== 'object') return undefined;
  const target = squash(camelKey);
  const key = Object.keys(body).find((k) => squash(k) === target);
  return key === undefined ? undefined : body[key];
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

/** Every account id and contact id referenced anywhere in a request body or params. */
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
      const id = Number(value);
      const isId =
        (typeof value === 'number' || typeof value === 'string') &&
        Number.isInteger(id) &&
        id > 0;
      if (isId && k.endsWith('accountid')) accountIds.add(id);
      else if (isId && CONTACT_KEYS.has(k)) contactIds.add(id);
      else visit(value, depth + 1);
    }
  };
  sources.forEach((s) => visit(s, 0));
  return { accountIds: [...accountIds], contactIds: [...contactIds] };
};
