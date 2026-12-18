import { QboResource } from './QboColumns';
import { mapQboAccountType } from './QboAccountTypes';
import {
  CellValue,
  cellText,
  centsToAmount,
  normaliseHeader,
  parseMoneyToCents,
  parseConversionDate,
  parseQboDate,
  splitFullName,
} from './QboValues';

export interface RowError {
  code: string;
  message: string;
  field?: string;
  /** G38 slice 4: machine-readable detail (e.g. CURRENCY_MISMATCH `{field, currency_code, allowed}`). */
  details?: Record<string, unknown>;
}

export interface ParsedAccount {
  name: string;
  fullName: string;
  parentPath: string[];
  accountType: string;
  detailType: string | null;
  qboType: string;
  description?: string;
  code?: string;
}

export interface ParsedContact {
  displayName: string;
  fullName: string;
  parentPath: string[];
  companyName?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  workPhone?: string;
  personalPhone?: string;
  website?: string;
  billingAddress1?: string;
  billingAddressCity?: string;
  billingAddressState?: string;
  billingAddressPostcode?: string;
  billingAddressCountry?: string;
  note?: string;
  terms?: string;
  currency?: string;
}

export interface ParsedItem {
  name: string;
  type: 'service' | 'non-inventory' | 'inventory';
  code?: string;
  sellable: boolean;
  purchasable: boolean;
  sellPrice?: number;
  costPrice?: number;
  sellDescription?: string;
  purchaseDescription?: string;
  incomeAccount?: string;
  expenseAccount?: string;
  inventoryAccount?: string;
}

export interface ParsedOpenItem {
  /** Customer (invoices) or vendor (bills) full name. */
  contactName: string;
  number: string;
  date: string;
  dueDate: string;
  terms?: string;
  memo?: string;
  amountCents: number;
  openCents: number;
}

export interface ParsedRow<T = any> {
  key: string;
  data: T | null;
  errors: RowError[];
  warnings: string[];
}

export interface ParseOptions {
  /** YYYY-MM-DD: open items must be dated on or before it. */
  conversionDate?: string;
}

/** Engine limits (CreateAccountDTO): name 3-255 characters, code 3-6. */
const ACCOUNT_NAME_MIN = 3;
const ACCOUNT_CODE_MIN = 3;
const ACCOUNT_CODE_MAX = 6;
/** A4: up to four levels of sub-customers below the top-level customer. */
export const MAX_SUB_CUSTOMER_DEPTH = 4;

const optional = (value: CellValue) => cellText(value) || undefined;

const err = (code: string, message: string, field?: string): RowError => ({
  code,
  message,
  ...(field ? { field } : {}),
});

function parseAccount(
  cells: Record<string, CellValue>,
): ParsedRow<ParsedAccount> {
  const errors: RowError[] = [];
  const warnings: string[] = [];
  const fullName = splitFullName(cellText(cells.name)).join(':');
  const path = splitFullName(fullName);
  const name = path[path.length - 1] || '';
  if (!name)
    errors.push(err('NAME_REQUIRED', 'Account name is required.', 'name'));
  else if (name.length < ACCOUNT_NAME_MIN || name.length > 255) {
    errors.push(
      err(
        'ACCOUNT_NAME_INVALID',
        'Account names must be 3-255 characters.',
        'name',
      ),
    );
  }
  const qboType = cellText(cells.type);
  const mapping = mapQboAccountType(qboType, cellText(cells.detailType));
  if (!mapping.accountType) {
    errors.push(
      err('ACCOUNT_TYPE_UNKNOWN', `Unknown account type "${qboType}".`, 'type'),
    );
  }
  if (mapping.warning) warnings.push(mapping.warning);
  const code = optional(cells.code);
  if (
    code &&
    (code.length < ACCOUNT_CODE_MIN || code.length > ACCOUNT_CODE_MAX)
  ) {
    errors.push(
      err(
        'ACCOUNT_CODE_INVALID',
        'Account numbers must be 3-6 characters.',
        'code',
      ),
    );
  }
  return {
    key: fullName,
    errors,
    warnings,
    data: errors.length
      ? null
      : {
          name,
          fullName,
          parentPath: path.slice(0, -1),
          accountType: mapping.accountType,
          detailType: mapping.detailType,
          qboType,
          description: optional(cells.description),
          code,
        },
  };
}

function parseContact(
  cells: Record<string, CellValue>,
  kind: 'customer' | 'vendor',
): ParsedRow<ParsedContact> {
  const errors: RowError[] = [];
  const warnings: string[] = [];
  const path = splitFullName(cellText(cells.name));
  const fullName = path.join(':');
  if (!path.length) {
    errors.push(err('NAME_REQUIRED', 'Display name is required.', 'name'));
  }
  if (kind === 'vendor' && path.length > 1) {
    // Vendors have no hierarchy; a colon is part of the name.
    path.splice(0, path.length, fullName);
  }
  if (kind === 'customer' && path.length - 1 > MAX_SUB_CUSTOMER_DEPTH) {
    errors.push(
      err(
        'SUB_CUSTOMER_DEPTH_EXCEEDED',
        `Sub-customers can be at most ${MAX_SUB_CUSTOMER_DEPTH} levels below the top-level customer.`,
        'name',
      ),
    );
  }
  const email = optional(cells.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push(
      err('EMAIL_INVALID', `"${email}" is not an email address.`, 'email'),
    );
  }
  const opening = parseMoneyToCents(cells.openingBalance);
  if (opening) {
    warnings.push(
      'The opening balance is not imported: import the open ' +
        (kind === 'customer' ? 'invoices' : 'bills') +
        ' instead, so A/R and A/P are not counted twice.',
    );
  }
  const terms = optional(cells.terms);
  if (kind === 'vendor' && terms) {
    warnings.push(
      'Vendor terms are not stored yet; the terms column is ignored.',
    );
  }
  return {
    key: fullName,
    errors,
    warnings,
    data: errors.length
      ? null
      : {
          displayName: path[path.length - 1],
          fullName,
          parentPath: path.slice(0, -1),
          companyName: optional(cells.company),
          firstName: optional(cells.firstName),
          lastName: optional(cells.lastName),
          email,
          workPhone: optional(cells.phone),
          personalPhone: optional(cells.mobile),
          website: optional(cells.website),
          billingAddress1: optional(cells.street),
          billingAddressCity: optional(cells.city),
          billingAddressState: optional(cells.state),
          billingAddressPostcode: optional(cells.zip),
          billingAddressCountry: optional(cells.country),
          note: optional(cells.notes),
          terms: kind === 'customer' ? terms : undefined,
          currency: optional(cells.currency),
        },
  };
}

const ITEM_TYPES: Record<string, ParsedItem['type']> = {
  service: 'service',
  noninventory: 'non-inventory',
  inventory: 'inventory',
  inventorypart: 'inventory',
};

function parseItem(cells: Record<string, CellValue>): ParsedRow<ParsedItem> {
  const errors: RowError[] = [];
  const warnings: string[] = [];
  const name = cellText(cells.name);
  if (!name)
    errors.push(
      err('NAME_REQUIRED', 'Product/service name is required.', 'name'),
    );
  const typeText = cellText(cells.type) || 'Service';
  const type = ITEM_TYPES[normaliseHeader(typeText)];
  if (!type) {
    errors.push(
      err(
        'ITEM_TYPE_UNSUPPORTED',
        `Type "${typeText}" is not supported (use Service, Non-inventory or Inventory).`,
        'type',
      ),
    );
  }
  const price = parseMoneyToCents(cells.price);
  const cost = parseMoneyToCents(cells.cost);
  if (Number.isNaN(price))
    errors.push(
      err('AMOUNT_INVALID', 'Sales price is not an amount.', 'price'),
    );
  if (Number.isNaN(cost))
    errors.push(
      err('AMOUNT_INVALID', 'Purchase cost is not an amount.', 'cost'),
    );
  const incomeAccount = optional(cells.incomeAccount);
  const expenseAccount = optional(cells.expenseAccount);
  const inventoryAccount = optional(cells.inventoryAccount);
  const sellable =
    Boolean(incomeAccount) || (price !== null && !Number.isNaN(price));
  const purchasable =
    Boolean(expenseAccount) ||
    (cost !== null && !Number.isNaN(cost) && cost !== 0);
  if (sellable && !incomeAccount) {
    errors.push(
      err(
        'INCOME_ACCOUNT_REQUIRED',
        'An income account is required for an item with a sales price.',
        'incomeAccount',
      ),
    );
  }
  if (purchasable && !expenseAccount && type !== 'inventory') {
    errors.push(
      err(
        'EXPENSE_ACCOUNT_REQUIRED',
        'An expense account is required for an item with a purchase cost.',
        'expenseAccount',
      ),
    );
  }
  if (parseMoneyToCents(cells.qtyOnHand)) {
    warnings.push(
      'Quantity on hand is not imported; record it with an inventory adjustment.',
    );
  }
  return {
    key: name,
    errors,
    warnings,
    data: errors.length
      ? null
      : {
          name,
          type,
          code: optional(cells.sku),
          sellable,
          purchasable,
          sellPrice: price !== null ? centsToAmount(price) : undefined,
          costPrice: cost !== null ? centsToAmount(cost) : undefined,
          sellDescription: optional(cells.salesDescription),
          purchaseDescription: optional(cells.purchaseDescription),
          incomeAccount,
          expenseAccount,
          inventoryAccount,
        },
  };
}

function parseOpenItem(
  cells: Record<string, CellValue>,
  kind: 'invoice' | 'bill',
  options: ParseOptions,
): ParsedRow<ParsedOpenItem> {
  const errors: RowError[] = [];
  const contactField = kind === 'invoice' ? 'customer' : 'vendor';
  const label = kind === 'invoice' ? 'Invoice' : 'Bill';
  const txnType = cellText(cells.txnType);
  if (txnType && normaliseHeader(txnType) !== normaliseHeader(label)) {
    errors.push(
      err(
        'UNSUPPORTED_TRANSACTION_TYPE',
        `Only ${label.toLowerCase()}s can be imported here, not "${txnType}".`,
        'txnType',
      ),
    );
  }
  const contactName = splitFullName(cellText(cells[contactField])).join(':');
  if (!contactName) {
    errors.push(
      err(
        'CONTACT_REQUIRED',
        `${kind === 'invoice' ? 'Customer' : 'Vendor'} is required.`,
        contactField,
      ),
    );
  }
  const number = cellText(cells.num);
  if (kind === 'invoice' && !number) {
    errors.push(
      err('NUMBER_REQUIRED', 'Invoice number (Num) is required.', 'num'),
    );
  }
  const date = parseQboDate(cells.date);
  if (!date)
    errors.push(err('DATE_INVALID', 'Date is missing or not a date.', 'date'));
  const dueDateText = cellText(cells.dueDate);
  const dueDate = dueDateText ? parseQboDate(cells.dueDate) : date;
  if (dueDateText && !dueDate)
    errors.push(err('DATE_INVALID', 'Due date is not a date.', 'dueDate'));
  // Compare normalised YYYY-MM-DD strings only (raw input such as "2025-6-30" sorts wrongly).
  const cutoff = options.conversionDate
    ? parseConversionDate(options.conversionDate)
    : null;
  if (date && cutoff && date > cutoff) {
    errors.push(
      err(
        'DATE_AFTER_CONVERSION',
        `The date is after the conversion date ${cutoff}.`,
        'date',
      ),
    );
  }
  const openCents = parseMoneyToCents(cells.openBalance);
  const amountRaw = parseMoneyToCents(cells.amount);
  if (openCents === null || Number.isNaN(openCents) || openCents <= 0) {
    errors.push(
      err(
        'OPEN_BALANCE_INVALID',
        'Open balance must be a positive amount.',
        'openBalance',
      ),
    );
  }
  if (Number.isNaN(amountRaw))
    errors.push(err('AMOUNT_INVALID', 'Amount is not an amount.', 'amount'));
  const amountCents =
    amountRaw === null || Number.isNaN(amountRaw) ? openCents : amountRaw;
  if (openCents > 0 && amountCents !== null && openCents > amountCents) {
    errors.push(
      err(
        'OPEN_BALANCE_EXCEEDS_AMOUNT',
        'Open balance is more than the amount.',
        'openBalance',
      ),
    );
  }
  const key =
    kind === 'invoice' ? number : `${contactName}|${number}|${date ?? ''}`;
  return {
    key,
    errors,
    warnings: [],
    data: errors.length
      ? null
      : {
          contactName,
          number,
          date,
          dueDate: dueDate || date,
          terms: optional(cells.terms),
          memo: optional(cells.memo),
          amountCents,
          openCents,
        },
  };
}

/** Validates one mapped row of a QuickBooks export and returns its natural key and parsed data. */
export function parseQboRow(
  resource: QboResource,
  cells: Record<string, CellValue>,
  options: ParseOptions = {},
): ParsedRow {
  switch (resource) {
    case 'accounts':
      return parseAccount(cells);
    case 'customers':
      return parseContact(cells, 'customer');
    case 'vendors':
      return parseContact(cells, 'vendor');
    case 'items':
      return parseItem(cells);
    case 'invoices':
      return parseOpenItem(cells, 'invoice', options);
    case 'bills':
      return parseOpenItem(cells, 'bill', options);
  }
}
