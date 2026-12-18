import { createHash } from 'crypto';
import { ACCOUNT_TYPES } from '@/constants/accounts';
import { transactionIncrement } from '@/utils/transaction-increment';
import { SUPPORTED_EXPENSE_PAYMENT_ACCOUNT_TYPES } from '@/modules/Expenses/constants';
import {
  OPENING_JOURNAL_EXTERNAL_ID,
  OPENING_JOURNAL_NUMBER,
} from '../Migration.constants';
import { IndexAccount, IndexContact } from './QboPlanner';
import { RowError } from './QboRows';
import { QboSheetRow } from './QboSheet';
import {
  TXN_HEADER_FIELDS,
  TxnResource,
  isPaymentTxn,
  isSalesTxn,
} from './QboTxnColumns';
import {
  CellValue,
  cellText,
  normaliseHeader,
  parseQboDate,
} from './QboValues';

/**
 * Evenbooks M8 G38: groups line rows into transactions and validates them against the company (pure; the
 * service builds the index). All money is integer cents and quantities integer 1/10,000 units.
 * See docs/evenbooks/design/m8-g38-import.md.
 */

export const QTY_SCALE = 4;
const QTY_ONE = 10 ** QTY_SCALE;

export interface TxnIndex {
  /** external id -> entity id, for this resource's entity type and source. */
  links: Map<string, number>;
  accounts: IndexAccount[];
  customers: IndexContact[];
  vendors: IndexContact[];
  items: Array<{
    id: number;
    name: string;
    sellable: boolean;
    purchasable?: boolean;
    active?: boolean;
  }>;
  /** lower-cased document number -> document id (journal, estimate, receipt or credit note numbers). */
  documentNumbers: Map<string, number>;
  /** Date of the M2 opening-balance journal, if posted. */
  openingBalanceDate: string | null;
  /**
   * Slice 2, payments (slice 3, also credits): the invoices (payments received, credit memos) or bills (bill
   * payments, vendor credits) that can be paid or credited.
   */
  openDocs?: OpenDoc[];
  /** Linked payment or credit id -> (invoice or bill id -> cents it applies today). */
  appliedByLinked?: Map<number, Map<number, number>>;
  /** Slice 2: tax rates, used only when sales tax is on. */
  taxRates?: Array<{ id: number; code: string; name: string; active: boolean }>;
  salesTaxEnabled?: boolean;
  /** Slice 2: tracking categories (Class, Location) with their options and enabled modules. */
  tracking?: TrackingIndex[];
  /**
   * Journals: the engine's manual journal auto-numbering (settings `manual_journals.auto_increment`).
   * When off, a journal without a number gets `importJournalNumber(key)`. Unset means on.
   */
  journalAutoNumber?: boolean;
  /** Slice 3: the engine's next journal number (prefix included) when auto-numbering is on. */
  journalNextNumber?: string;
  /** Slice 4: the home currency, and contact / account currencies (only those that are set). */
  baseCurrency?: string;
  contactCurrencies?: Map<number, string>;
  accountCurrencies?: Map<number, string>;
  /** Slice 4: linked credit memo / vendor credit id -> cents refunded from it. */
  refundedByLinked?: Map<number, number>;
}

export interface OpenDoc {
  id: number;
  number: string;
  /** Customer of an invoice or vendor of a bill. */
  contactId: number;
  /** Due amount in cents (the engine's dueAmount). */
  dueCents: number;
  /** Invoice delivered / bill opened: only these can be paid. */
  payable: boolean;
}

export interface TrackingIndex {
  id: number;
  name: string;
  modules: string[];
  options: Array<{ id: number; name: string; active: boolean }>;
}

export interface TxnLine {
  row: number;
  accountId?: number;
  itemId?: number;
  contactId?: number;
  description?: string;
  debitCents?: number;
  creditCents?: number;
  amountCents: number;
  qtyUnits?: number;
  rateCents?: number;
  /** Slice 2: the invoice or bill a payment line applies to. */
  docId?: number;
  taxRateId?: number;
  trackingCategories?: Array<{ categoryId: number; optionId: number }>;
}

export interface TxnDoc {
  number?: string;
  date: string;
  expirationDate?: string;
  memo?: string;
  customerId?: number;
  payeeId?: number;
  paymentAccountId?: number;
  depositAccountId?: number;
  vendorId?: number;
  referenceNo?: string;
  lines: TxnLine[];
  /** Net total: sales documents after the discount; payments include the unapplied amount. */
  totalCents: number;
  /** Slice 3: transaction discount in cents (sent to the engine as an amount). */
  discountCents?: number;
  /** Slice 3: payments, the part not applied to an invoice or bill (customer credit / vendor prepayment). */
  unappliedCents?: number;
  /** Slice 3: credit memos and vendor credits, the invoices or bills the file applies the credit to. */
  applications?: TxnApplication[];
  /** Slice 4, payments: the contact's currency (the payment's currency). */
  currencyCode?: string;
  /** Slice 4, payments: the exchange rate given in the file (foreign contacts only), as written. */
  fileExchangeRate?: string;
  /** Slice 4, payments: the rate sent to the engine (set by the service's FX check). */
  exchangeRate?: number;
}

export interface TxnApplication {
  row: number;
  docId: number;
  /** The amount the credit should apply to the document. */
  amountCents: number;
  /** What the import still has to apply (0 when a re-import finds it already applied). */
  toApplyCents: number;
}

export interface TxnPlannedRow {
  /** First file row of the transaction. */
  row: number;
  rows: number[];
  key: string;
  action: 'create' | 'update' | null;
  entityId?: number;
  errors: RowError[];
  warnings: string[];
  /** Display data for the preview. */
  data: Record<string, unknown>;
  doc?: TxnDoc;
}

const lower = (s: string) => s.trim().toLowerCase();
const PARENT_TYPE = new Map(ACCOUNT_TYPES.map((t) => [t.key, t.parentType]));
const EXPENSE_PAYMENT_TYPES = new Set<string>(
  SUPPORTED_EXPENSE_PAYMENT_ACCOUNT_TYPES,
);

export type ScaledResult = number | null | 'invalid' | 'precision';

/**
 * Parses "1,234.5678", "$12.00", "(12.00)" or "-3" to an integer scaled by 10^scale, without floating-point
 * arithmetic on text. null = empty; 'precision' = more decimals than the scale (never rounded silently).
 */
export function parseScaled(value: CellValue, scale: number): ScaledResult {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'invalid';
    const scaled = value * 10 ** scale;
    const rounded = Math.round(scaled);
    if (Math.abs(scaled - rounded) > 1e-6) return 'precision';
    return Number.isSafeInteger(rounded) ? rounded : 'invalid';
  }
  let text = cellText(value);
  if (!text) return null;
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = text.replace(/[$,\s]/g, '');
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  }
  const m = /^(\d*)(?:\.(\d*))?$/.exec(text);
  if (!m || (!m[1] && !m[2])) return 'invalid';
  let frac = (m[2] || '').replace(/0+$/, '');
  if (frac.length > scale) return 'precision';
  frac = frac.padEnd(scale, '0');
  const result = Number(`${m[1] || '0'}${frac}`);
  if (!Number.isSafeInteger(result)) return 'invalid';
  return negative ? -result : result;
}

const err = (code: string, message: string, field?: string): RowError => ({
  code,
  message,
  ...(field ? { field } : {}),
});

/** Resolves by full name ("Parent:Child"), then by a unique leaf name. */
function byName<T extends { fullName: string }>(
  list: T[],
  leaf: (t: T) => string,
) {
  const full = new Map<string, T>();
  const leaves = new Map<string, T[]>();
  for (const t of list) {
    full.set(lower(t.fullName), t);
    const k = lower(leaf(t));
    leaves.set(k, [...(leaves.get(k) || []), t]);
  }
  return (name: string): T | undefined => {
    const k = lower(name);
    if (full.has(k)) return full.get(k);
    const candidates = leaves.get(k) || [];
    return candidates.length === 1 ? candidates[0] : undefined;
  };
}

const MONEY_FIELDS: Record<'journal' | 'other', string[]> = {
  journal: ['debit', 'credit'],
  other: ['amount'],
};

const moneyFields = (resource: TxnResource) =>
  MONEY_FIELDS[resource === 'journal-entries' ? 'journal' : 'other'];

function isMoneyEmpty(resource: TxnResource, r: QboSheetRow) {
  return moneyFields(resource).every((f) => !cellText(r.cells[f]));
}

/** Cents of a money cell: 0 when empty, null when unparseable. */
function cents(value: CellValue): number | null {
  const v = parseScaled(value, 2);
  if (v === null) return 0;
  return typeof v === 'number' ? v : null;
}

interface JournalTotals {
  counted: number;
  debits: number;
  credits: number;
  valid: boolean;
}

/** Running totals per group, extended only by rows added since the last call (each row is read once). */
const journalTotals = new WeakMap<Group, JournalTotals>();

/**
 * True when a journal row's money exactly equals the entry's running totals, in integer cents: debit = sum
 * of debits and credit = sum of credits (the per-transaction TOTAL row of a QuickBooks Journal report).
 * Only journals use this: a real line dropped by mistake leaves the entry unbalanced, which is reported.
 */
function matchesJournalTotal(g: Group, r: QboSheetRow): boolean {
  const debit = cents(r.cells.debit);
  const credit = cents(r.cells.credit);
  if (debit === null || credit === null) return false;
  const t = runningTotals(g);
  return t.valid && debit === t.debits && credit === t.credits;
}

/** True when the entry's lines so far balance (debits = credits > 0); unparseable money counts as not balanced. */
function isBalanced(g: Group): boolean {
  const t = runningTotals(g);
  return t.valid && t.debits > 0 && t.debits === t.credits;
}

function runningTotals(g: Group): JournalTotals {
  let t = journalTotals.get(g);
  if (!t) {
    t = { counted: 0, debits: 0, credits: 0, valid: true };
    journalTotals.set(g, t);
  }
  for (; t.counted < g.rows.length; t.counted++) {
    if (!t.valid) continue;
    const line = g.rows[t.counted];
    const d = cents(line.cells.debit);
    const c = cents(line.cells.credit);
    if (d === null || c === null) {
      t.valid = false;
      continue;
    }
    t.debits += d;
    t.credits += c;
  }
  return t;
}

interface Group {
  num: string;
  rows: QboSheetRow[];
  errors: RowError[];
  /** Journals without a number: the entry's date (normalised), for grouping further dated rows. */
  date?: string;
}

/**
 * One transaction per number; a row without number and date continues the transaction above it.
 * Slice 2, journals without a number: a dated row continues the entry above when that entry also has no
 * number, the same date, and does not balance yet; otherwise it starts a new entry.
 */
export function groupTxnRows(
  resource: TxnResource,
  rows: QboSheetRow[],
): Group[] {
  const groups: Group[] = [];
  const byNum = new Map<string, Group>();
  const lineField = isSalesTxn(resource)
    ? 'item'
    : isPaymentTxn(resource)
      ? 'doc'
      : 'account';
  let current: Group | null = null;
  for (const r of rows) {
    const num = cellText(r.cells.num);
    const date = cellText(r.cells.date);
    if (!num && !date) {
      // A report subtotal row carries no line content (no account/item, description, qty or rate) and either
      // no money or, for journals only, money that exactly equals the entry's running debit and credit totals
      // (the per-transaction TOTAL row of a QuickBooks Journal report). For other types any row with money
      // goes through the normal checks (a missing account or item is an error), so no money is dropped.
      const isSubtotal =
        !cellText(r.cells[lineField]) &&
        !cellText(r.cells.description) &&
        !cellText(r.cells.qty) &&
        !cellText(r.cells.rate) &&
        // Slice 3: a credit's application or a payment total is content, never a subtotal.
        !cellText(r.cells.applyDoc) &&
        !cellText(r.cells.applyAmount) &&
        !cellText(r.cells.total) &&
        (isMoneyEmpty(resource, r) ||
          (resource === 'journal-entries' &&
            current !== null &&
            matchesJournalTotal(current, r)));
      if (isSubtotal) continue;
      if (current) {
        current.rows.push(r);
        continue;
      }
      groups.push({
        num: '',
        rows: [r],
        errors: [
          err(
            'LINE_WITHOUT_TRANSACTION',
            `Row ${r.row} has no number or date and no transaction above it.`,
          ),
        ],
      });
      continue;
    }
    const existing = num ? byNum.get(lower(num)) : undefined;
    if (existing) {
      existing.rows.push(r);
      current = existing;
      continue;
    }
    const day = parseQboDate(date) || date;
    if (
      !num &&
      resource === 'journal-entries' &&
      current &&
      !current.num &&
      current.date === day &&
      !isBalanced(current)
    ) {
      current.rows.push(r);
      continue;
    }
    current = {
      num,
      rows: [r],
      errors: [],
      ...(num ? {} : { date: day }),
    };
    groups.push(current);
    if (num) byNum.set(lower(num), current);
  }
  return groups;
}

/** Header values of a group: the first non-empty value per field; a different later value is an error. */
function headerValues(resource: TxnResource, g: Group) {
  const values: Record<string, string> = {};
  for (const field of TXN_HEADER_FIELDS[resource]) {
    for (const r of g.rows) {
      const v = cellText(r.cells[field]);
      if (!v) continue;
      if (values[field] === undefined) values[field] = v;
      else if (lower(values[field]) !== lower(v)) {
        g.errors.push(
          err(
            'HEADER_CONFLICT',
            `Row ${r.row} has ${field} "${v}" but the transaction's first row has "${values[field]}". Lines of one transaction share these values.`,
            field,
          ),
        );
      }
    }
  }
  return values;
}

const money = (
  value: CellValue,
  field: string,
  row: number,
  errors: RowError[],
): number | null => {
  const v = parseScaled(value, 2);
  if (v === 'invalid' || v === 'precision') {
    errors.push(
      err(
        'AMOUNT_INVALID',
        v === 'precision'
          ? `Row ${row}: ${field} "${cellText(value)}" has more than 2 decimals.`
          : `Row ${row}: ${field} "${cellText(value)}" is not an amount.`,
        field,
      ),
    );
    return null;
  }
  return v;
};

const tooLarge = (row?: number) =>
  err(
    'AMOUNT_TOO_LARGE',
    `${row ? `Row ${row}: ` : ''}the amount is too large to import exactly.`,
  );

/** Journal numbers the opening-balance journal owns (number and external id), compared lower-cased. */
const RESERVED_NUMBERS = new Set(
  [OPENING_JOURNAL_NUMBER, OPENING_JOURNAL_EXTERNAL_ID].map((n) =>
    n.toLowerCase(),
  ),
);

/** Inactive accounts/items and totals past the safe-integer range, checked on the built document. */
function checkDoc(doc: TxnDoc, ctx: Ctx, errors: RowError[]) {
  const accounts = new Map(ctx.index.accounts.map((a) => [a.id, a]));
  const items = new Map(ctx.index.items.map((i) => [i.id, i]));
  const reported = new Set<string>();
  const inactive = (code: string, label: string, name: string) => {
    if (reported.has(`${code}:${name}`)) return;
    reported.add(`${code}:${name}`);
    errors.push(
      err(code, `${label} "${name}" is inactive; make it active first.`),
    );
  };
  for (const id of [
    doc.paymentAccountId,
    doc.depositAccountId,
    ...doc.lines.map((l) => l.accountId),
  ]) {
    const a = id !== undefined ? accounts.get(id) : undefined;
    if (a && a.active === false)
      inactive('ACCOUNT_INACTIVE', 'Account', a.fullName);
  }
  for (const l of doc.lines) {
    const i = l.itemId !== undefined ? items.get(l.itemId) : undefined;
    if (i && i.active === false)
      inactive('ITEM_INACTIVE', 'Product or service', i.name);
  }
  const sums = [
    doc.totalCents,
    ...doc.lines.flatMap((l) => [
      l.amountCents,
      l.debitCents ?? 0,
      l.creditCents ?? 0,
    ]),
  ];
  if (
    !sums.every(Number.isSafeInteger) &&
    !errors.some((e) => e.code === 'AMOUNT_TOO_LARGE')
  ) {
    errors.push(tooLarge());
  }
}

interface Ctx {
  index: TxnIndex;
  account: (name: string) => IndexAccount | undefined;
  customer: (name: string) => IndexContact | undefined;
  vendor: (name: string) => IndexContact | undefined;
  item: (name: string) => TxnIndex['items'][number] | undefined;
  taxRate: (
    text: string,
  ) => NonNullable<TxnIndex['taxRates']>[number] | undefined;
  openDocs: (number: string) => OpenDoc[];
  /** Header text of each mapped column (slice 3: tells a percentage discount column). */
  columns: Record<string, string>;
}

/** Engine tracking-category module of each type (class/location lines). */
const TRACKING_MODULE: Partial<Record<TxnResource, string>> = {
  'journal-entries': 'manual_journals',
  expenses: 'expenses',
  estimates: 'sale_estimates',
  'sales-receipts': 'sale_receipts',
  'credit-memos': 'credit_notes',
  'vendor-credits': 'vendor_credits',
};

const TRACKING_FIELDS = [
  { field: 'class', label: 'Class', code: 'CLASS_NOT_FOUND' },
  { field: 'location', label: 'Location', code: 'LOCATION_NOT_FOUND' },
];

/** Discount text is "none" when empty or zero ("0", "0.00", "0%"). */
const isZeroDiscount = (text: string) => {
  const v = parseScaled(text.replace(/%$/, ''), 4);
  return v === null || v === 0;
};

/**
 * Slice 2: class/location on every line type; tax code, other tax columns and discount on item lines.
 * What the engine can hold is imported; anything else is reported per row, never dropped silently.
 */
function lineExtras(
  resource: TxnResource,
  r: QboSheetRow,
  ctx: Ctx,
  errors: RowError[],
  warnings: string[],
  line: TxnLine,
) {
  for (const t of TRACKING_FIELDS) {
    const value = cellText(r.cells[t.field]);
    if (!value) continue;
    const category = (ctx.index.tracking || []).find(
      (c) => lower(c.name) === lower(t.label),
    );
    const module = TRACKING_MODULE[resource];
    if (!category || !module || !category.modules.includes(module)) {
      warnings.push(
        `Row ${r.row}: ${t.label} "${value}" not imported; ${
          category
            ? `${t.label} is not turned on for ${LABEL[resource]}s`
            : `the company has no ${t.label} list`
        }.`,
      );
      continue;
    }
    const option = category.options.find(
      (o) => lower(o.name) === lower(value) && o.active !== false,
    );
    if (!option) {
      errors.push(
        err(
          t.code,
          `Row ${r.row}: no active ${t.label.toLowerCase()} named "${value}".`,
          t.field,
        ),
      );
      continue;
    }
    (line.trackingCategories ||= []).push({
      categoryId: category.id,
      optionId: option.id,
    });
  }
  if (!isSalesTxn(resource)) return;
  const noTax = (text: string) => NO_TAX.has(lower(text).replace(/[.$]/g, ''));
  const code = cellText(r.cells.taxRate);
  let taxWarned = false;
  if (code && !noTax(code)) {
    if (!ctx.index.salesTaxEnabled) {
      warnings.push(
        `Row ${r.row}: tax "${code}" not imported; sales tax is turned off.`,
      );
      taxWarned = true;
    } else {
      const rate = ctx.taxRate(code);
      if (!rate) {
        errors.push(
          err(
            'TAX_RATE_NOT_FOUND',
            `Row ${r.row}: no active tax rate with the code or name "${code}".`,
            'taxRate',
          ),
        );
      } else {
        line.taxRateId = rate.id;
      }
    }
  }
  const other = cellText(r.cells.tax);
  if (
    other &&
    !noTax(other) &&
    line.taxRateId === undefined &&
    !taxWarned &&
    !(code && !noTax(code))
  ) {
    warnings.push(
      `Row ${r.row}: tax "${other}" not imported; add a Tax code column naming a tax rate to import tax.`,
    );
  }
  const discount = cellText(r.cells.discount);
  if (
    discount &&
    !isZeroDiscount(discount) &&
    !TXN_HEADER_FIELDS[resource].includes('discount')
  ) {
    warnings.push(
      `Row ${r.row}: discount "${discount}" not imported; the total will differ from the original.`,
    );
  }
}

function planJournal(
  g: Group,
  h: Record<string, string>,
  ctx: Ctx,
  doc: TxnDoc,
  warnings: string[],
) {
  const errors = g.errors;
  if (
    h.txnType &&
    !['journalentry', 'journal'].includes(normaliseHeader(h.txnType))
  ) {
    errors.push(
      err(
        'UNSUPPORTED_TRANSACTION_TYPE',
        `"${h.txnType}" is not a journal entry; import it with its own type.`,
        'txnType',
      ),
    );
  }
  let debits = 0;
  let credits = 0;
  for (const r of g.rows) {
    const accountName = cellText(r.cells.account);
    const account = accountName ? ctx.account(accountName) : undefined;
    if (!account) {
      errors.push(
        err(
          'ACCOUNT_NOT_FOUND',
          accountName
            ? `Row ${r.row}: no account named "${accountName}".`
            : `Row ${r.row}: the account is empty.`,
          'account',
        ),
      );
    }
    const debit = money(r.cells.debit, 'debit', r.row, errors) ?? 0;
    const credit = money(r.cells.credit, 'credit', r.row, errors) ?? 0;
    if (debit < 0 || credit < 0 || debit > 0 === credit > 0) {
      errors.push(
        err(
          'LINE_DEBIT_CREDIT',
          `Row ${r.row}: each line needs one positive debit or one positive credit.`,
        ),
      );
    }
    let contactId: number | undefined;
    const name = cellText(r.cells.name);
    if (name) {
      const c = ctx.customer(name);
      const v = ctx.vendor(name);
      const control =
        account?.accountType === 'accounts-receivable'
          ? 'customer'
          : account?.accountType === 'accounts-payable'
            ? 'vendor'
            : null;
      if (control && !(control === 'customer' ? c : v) && (c || v)) {
        errors.push(
          err(
            'CONTACT_TYPE_MISMATCH',
            `Row ${r.row}: a line on ${account.fullName} needs a ${control}, and "${name}" is not one.`,
            'name',
          ),
        );
      } else if (!control && c && v && c.id !== v.id) {
        errors.push(
          err(
            'CONTACT_AMBIGUOUS',
            `Row ${r.row}: "${name}" is both a customer and a vendor.`,
            'name',
          ),
        );
      } else if (!c && !v) {
        errors.push(
          err(
            'CONTACT_NOT_FOUND',
            `Row ${r.row}: no customer or vendor named "${name}".`,
            'name',
          ),
        );
      }
      contactId =
        control === 'vendor'
          ? v?.id
          : control === 'customer'
            ? c?.id
            : (c ?? v)?.id;
    }
    if (
      account &&
      ['accounts-receivable', 'accounts-payable'].includes(
        account.accountType,
      ) &&
      !name
    ) {
      errors.push(
        err(
          'CONTACT_REQUIRED',
          `Row ${r.row}: a line on ${account.fullName} needs a customer or vendor in Name.`,
          'name',
        ),
      );
    }
    debits += Math.max(debit, 0);
    credits += Math.max(credit, 0);
    const line: TxnLine = {
      row: r.row,
      accountId: account?.id,
      contactId,
      description: cellText(r.cells.description) || undefined,
      debitCents: debit > 0 ? debit : 0,
      creditCents: credit > 0 ? credit : 0,
      amountCents: debit > 0 ? debit : credit,
    };
    lineExtras('journal-entries', r, ctx, errors, warnings, line);
    doc.lines.push(line);
  }
  if (g.rows.length < 2) {
    errors.push(
      err('JOURNAL_TOO_FEW_LINES', 'A journal entry needs at least two lines.'),
    );
  }
  if (debits !== credits) {
    errors.push(
      err(
        'JOURNAL_UNBALANCED',
        `Debits ${(debits / 100).toFixed(2)} and credits ${(credits / 100).toFixed(2)} are not equal.`,
      ),
    );
  }
  doc.totalCents = debits;
}

function planExpense(
  g: Group,
  h: Record<string, string>,
  ctx: Ctx,
  doc: TxnDoc,
  warnings: string[],
) {
  const errors = g.errors;
  const pay = h.paymentAccount ? ctx.account(h.paymentAccount) : undefined;
  if (!pay) {
    errors.push(
      err(
        'PAYMENT_ACCOUNT_NOT_FOUND',
        h.paymentAccount
          ? `No account named "${h.paymentAccount}".`
          : 'The payment account is empty.',
        'paymentAccount',
      ),
    );
  } else if (!EXPENSE_PAYMENT_TYPES.has(pay.accountType)) {
    errors.push(
      err(
        'PAYMENT_ACCOUNT_INVALID',
        `"${pay.fullName}" (${pay.accountType}) cannot pay an expense; use a bank, cash, credit card or asset account.`,
        'paymentAccount',
      ),
    );
  }
  doc.paymentAccountId = pay?.id;
  if (h.payee) {
    const v = ctx.vendor(h.payee);
    if (!v)
      errors.push(
        err('PAYEE_NOT_FOUND', `No vendor named "${h.payee}".`, 'payee'),
      );
    doc.payeeId = v?.id;
  }
  for (const r of g.rows) {
    const accountName = cellText(r.cells.account);
    const account = accountName ? ctx.account(accountName) : undefined;
    if (!account) {
      errors.push(
        err(
          'ACCOUNT_NOT_FOUND',
          accountName
            ? `Row ${r.row}: no account named "${accountName}".`
            : `Row ${r.row}: the expense account is empty.`,
          'account',
        ),
      );
    }
    const amount = money(r.cells.amount, 'amount', r.row, errors);
    if (amount !== null && amount <= 0) {
      errors.push(
        err(
          'AMOUNT_INVALID',
          `Row ${r.row}: the amount must be more than zero.`,
          'amount',
        ),
      );
    }
    if (amount === null && cellText(r.cells.amount) === '') {
      errors.push(
        err('AMOUNT_INVALID', `Row ${r.row}: the amount is empty.`, 'amount'),
      );
    }
    const line: TxnLine = {
      row: r.row,
      accountId: account?.id,
      description: cellText(r.cells.description) || undefined,
      amountCents: amount ?? 0,
    };
    lineExtras('expenses', r, ctx, errors, warnings, line);
    doc.lines.push(line);
    doc.totalCents += amount ?? 0;
  }
}

const NO_TAX = new Set([
  '',
  'n',
  'no',
  'false',
  '0',
  '000',
  'non',
  'none',
  'exempt',
]);

function planSales(
  resource: TxnResource,
  g: Group,
  h: Record<string, string>,
  ctx: Ctx,
  doc: TxnDoc,
  warnings: string[],
) {
  const errors = g.errors;
  if (!g.num)
    errors.push(
      err('NUMBER_REQUIRED', 'Each transaction needs a number.', 'num'),
    );
  const purchase = resource === 'vendor-credits';
  let contact: IndexContact | undefined;
  if (purchase) {
    const vendor = h.vendor ? ctx.vendor(h.vendor) : undefined;
    contact = vendor;
    if (!vendor) {
      errors.push(
        err(
          'VENDOR_NOT_FOUND',
          h.vendor ? `No vendor named "${h.vendor}".` : 'The vendor is empty.',
          'vendor',
        ),
      );
    }
    doc.vendorId = vendor?.id;
    if (h.refNo) doc.referenceNo = h.refNo;
  } else {
    const customer = h.customer ? ctx.customer(h.customer) : undefined;
    contact = customer;
    if (!customer) {
      errors.push(
        err(
          'CUSTOMER_NOT_FOUND',
          h.customer
            ? `No customer named "${h.customer}".`
            : 'The customer is empty.',
          'customer',
        ),
      );
    }
    doc.customerId = customer?.id;
  }
  if (resource === 'estimates') {
    const exp = h.expirationDate ? parseQboDate(h.expirationDate) : doc.date;
    if (!exp) {
      errors.push(
        err(
          'DATE_INVALID',
          `Expiration date "${h.expirationDate}" is not a date.`,
          'expirationDate',
        ),
      );
    } else if (doc.date && exp < doc.date) {
      errors.push(
        err(
          'DATE_INVALID',
          'The expiration date is before the estimate date.',
          'expirationDate',
        ),
      );
    }
    doc.expirationDate = exp || undefined;
  }
  if (resource === 'sales-receipts') {
    const dep = h.depositAccount ? ctx.account(h.depositAccount) : undefined;
    if (!dep) {
      errors.push(
        err(
          'DEPOSIT_ACCOUNT_NOT_FOUND',
          h.depositAccount
            ? `No account named "${h.depositAccount}".`
            : 'Deposit to is empty.',
          'depositAccount',
        ),
      );
    } else if (PARENT_TYPE.get(dep.accountType) !== 'current-asset') {
      errors.push(
        err(
          'DEPOSIT_ACCOUNT_INVALID',
          `"${dep.fullName}" is not a current asset account (bank, cash or undeposited funds).`,
          'depositAccount',
        ),
      );
    }
    doc.depositAccountId = dep?.id;
  }
  // Slice 3: credit memos apply to invoices, vendor credits to bills.
  const applySide: DocSide | null =
    resource === 'credit-memos'
      ? 'invoice'
      : resource === 'vendor-credits'
        ? 'bill'
        : null;
  const applySeen = new Set<number>();
  for (const r of g.rows) {
    const applies =
      applySide !== null &&
      Boolean(cellText(r.cells.applyDoc) || cellText(r.cells.applyAmount));
    if (applies)
      planApplication(applySide, r, contact, ctx, doc, applySeen, errors);
    if (applies && !hasLineContent(r)) continue;
    const itemName = cellText(r.cells.item);
    const item = itemName ? ctx.item(itemName) : undefined;
    if (!item) {
      errors.push(
        err(
          'ITEM_NOT_FOUND',
          itemName
            ? `Row ${r.row}: no product or service named "${itemName}".`
            : `Row ${r.row}: the product/service is empty.`,
          'item',
        ),
      );
    } else if (purchase ? !item.purchasable : !item.sellable) {
      errors.push(
        purchase
          ? err(
              'ITEM_NOT_PURCHASABLE',
              `Row ${r.row}: "${item.name}" is not purchased.`,
              'item',
            )
          : err(
              'ITEM_NOT_SELLABLE',
              `Row ${r.row}: "${item.name}" is not sold.`,
              'item',
            ),
      );
    }
    const qtyRaw = parseScaled(r.cells.qty, QTY_SCALE);
    let qty = qtyRaw === null ? QTY_ONE : qtyRaw;
    if (typeof qty !== 'number' || qty <= 0) {
      errors.push(
        err(
          'QUANTITY_INVALID',
          `Row ${r.row}: quantity "${cellText(r.cells.qty)}" must be a positive number with at most ${QTY_SCALE} decimals.`,
          'qty',
        ),
      );
      qty = QTY_ONE;
    }
    const rate = money(r.cells.rate, 'rate', r.row, errors);
    const amount = money(r.cells.amount, 'amount', r.row, errors);
    let rateCents = rate;
    let amountCents: number | null = null;
    if (rate !== null) {
      const product = (qty as number) * rate;
      if (!Number.isSafeInteger(product)) {
        errors.push(tooLarge(r.row));
      } else if (product % QTY_ONE !== 0) {
        errors.push(
          err(
            'LINE_AMOUNT_NOT_EXACT',
            `Row ${r.row}: quantity × rate is not a whole number of cents.`,
            'rate',
          ),
        );
      }
      amountCents = Math.round(product / QTY_ONE);
      if (amount !== null && amount !== amountCents) {
        errors.push(
          err(
            'LINE_AMOUNT_MISMATCH',
            `Row ${r.row}: amount ${(amount / 100).toFixed(2)} is not quantity × rate (${(amountCents / 100).toFixed(2)}).`,
            'amount',
          ),
        );
      }
    } else if (amount !== null) {
      amountCents = amount;
      const scaled = amount * QTY_ONE;
      if (!Number.isSafeInteger(scaled)) {
        errors.push(tooLarge(r.row));
      } else if (scaled % (qty as number) !== 0) {
        errors.push(
          err(
            'LINE_AMOUNT_NOT_EXACT',
            `Row ${r.row}: amount ÷ quantity is not a whole number of cents; add a Rate.`,
            'amount',
          ),
        );
      }
      rateCents = Math.round(scaled / (qty as number));
    } else {
      errors.push(
        err(
          'LINE_AMOUNT_REQUIRED',
          `Row ${r.row}: give a rate or an amount.`,
          'amount',
        ),
      );
    }
    if ((rateCents ?? 0) < 0) {
      errors.push(
        err(
          'AMOUNT_INVALID',
          `Row ${r.row}: negative lines are not supported.`,
          'amount',
        ),
      );
    }
    const line: TxnLine = {
      row: r.row,
      itemId: item?.id,
      description: cellText(r.cells.description) || undefined,
      qtyUnits: qty as number,
      rateCents: rateCents ?? 0,
      amountCents: amountCents ?? 0,
    };
    lineExtras(resource, r, ctx, errors, warnings, line);
    doc.lines.push(line);
    doc.totalCents += amountCents ?? 0;
  }
  if (!doc.lines.length) {
    errors.push(
      err(
        'ITEM_NOT_FOUND',
        'The transaction has no product/service line.',
        'item',
      ),
    );
  }
  if (TXN_HEADER_FIELDS[resource].includes('discount') && h.discount) {
    planDiscount(h.discount, ctx.columns.discount || '', doc, errors, warnings);
  }
  if (doc.totalCents <= 0) {
    errors.push(
      err(
        'TOTAL_NOT_POSITIVE',
        'The transaction total must be more than zero.',
      ),
    );
  }
}

type DocSide = 'invoice' | 'bill';

/** A row carries an item line (as opposed to only a credit application). */
const hasLineContent = (r: QboSheetRow) =>
  ['item', 'description', 'qty', 'rate', 'amount'].some((f) =>
    cellText(r.cells[f]),
  );

/**
 * The invoice (customer side) or bill (vendor side) a payment line or credit application names: it must be
 * the contact's, payable (invoice delivered, bill open) and named once per payment or credit.
 */
function resolveDoc(
  side: DocSide,
  docNo: string,
  contact: IndexContact | undefined,
  row: number,
  ctx: Ctx,
  seen: Set<number>,
  what: 'payment' | 'credit',
  errors: RowError[],
): OpenDoc | undefined {
  const received = side === 'invoice';
  const candidates = ctx.openDocs(docNo);
  // Prefer the contact's own document; an invoice of another customer is reported as a mismatch.
  const target =
    candidates.find((d) => d.contactId === contact?.id) ??
    (received ? candidates[0] : undefined);
  if (!target) {
    errors.push(
      err(
        received ? 'INVOICE_NOT_FOUND' : 'BILL_NOT_FOUND',
        received || !contact
          ? `Row ${row}: no ${side} numbered "${docNo}".`
          : `Row ${row}: ${contact.displayName} has no bill numbered "${docNo}".`,
        what === 'payment' ? 'doc' : 'applyDoc',
      ),
    );
    return undefined;
  }
  const field = what === 'payment' ? 'doc' : 'applyDoc';
  if (received && contact && target.contactId !== contact.id) {
    errors.push(
      err(
        'INVOICE_CUSTOMER_MISMATCH',
        `Row ${row}: invoice ${docNo} belongs to another customer.`,
        field,
      ),
    );
  } else if (!target.payable) {
    errors.push(
      received
        ? err(
            'INVOICE_NOT_DELIVERED',
            `Row ${row}: invoice ${docNo} is a draft; deliver it before ${what === 'payment' ? 'recording payments' : 'applying credit'}.`,
            field,
          )
        : err(
            'BILL_NOT_OPEN',
            `Row ${row}: bill ${docNo} is a draft; open it before ${what === 'payment' ? 'recording payments' : 'applying credit'}.`,
            field,
          ),
    );
  } else if (seen.has(target.id)) {
    errors.push(
      err(
        'DUPLICATE_APPLICATION',
        `Row ${row}: ${side} ${docNo} appears twice in this ${what}; put its amount on one row.`,
        field,
      ),
    );
  }
  seen.add(target.id);
  return target;
}

/** Slice 3: one row's application of a credit memo (vendor credit) to an invoice (bill). */
function planApplication(
  side: DocSide,
  r: QboSheetRow,
  contact: IndexContact | undefined,
  ctx: Ctx,
  doc: TxnDoc,
  seen: Set<number>,
  errors: RowError[],
) {
  const docNo = cellText(r.cells.applyDoc);
  const amount = money(r.cells.applyAmount, 'applyAmount', r.row, errors);
  if (amount === null && !cellText(r.cells.applyAmount)) {
    errors.push(
      err(
        'AMOUNT_INVALID',
        `Row ${r.row}: the amount applied is empty.`,
        'applyAmount',
      ),
    );
  } else if (amount !== null && amount <= 0) {
    errors.push(
      err(
        'AMOUNT_INVALID',
        `Row ${r.row}: the amount applied must be more than zero.`,
        'applyAmount',
      ),
    );
  }
  if (!docNo) {
    errors.push(
      err(
        side === 'invoice' ? 'INVOICE_REQUIRED' : 'BILL_REQUIRED',
        `Row ${r.row}: name the ${side} this credit applies to.`,
        'applyDoc',
      ),
    );
    return;
  }
  const target = resolveDoc(
    side,
    docNo,
    contact,
    r.row,
    ctx,
    seen,
    'credit',
    errors,
  );
  if (target && amount !== null && amount > 0) {
    (doc.applications ||= []).push({
      row: r.row,
      docId: target.id,
      amountCents: amount,
      toApplyCents: amount,
    });
  }
}

/**
 * Slice 3: a transaction discount, an amount or a percentage of the subtotal, kept as integer cents. A
 * percentage becomes an amount (half up to the cent) because the engine computes percentages in floating point.
 */
function planDiscount(
  text: string,
  header: string,
  doc: TxnDoc,
  errors: RowError[],
  warnings: string[],
) {
  if (isZeroDiscount(text)) return;
  const trimmed = text.trim();
  const percent = /%$/.test(trimmed) || /%|percent|rate/i.test(header);
  const value = parseScaled(trimmed.replace(/%$/, ''), percent ? QTY_SCALE : 2);
  const subtotal = doc.totalCents;
  if (
    typeof value !== 'number' ||
    value < 0 ||
    (percent && value > 100 * QTY_ONE)
  ) {
    errors.push(
      err(
        'DISCOUNT_INVALID',
        percent
          ? `Discount "${text}" must be a percentage from 0 to 100 with at most ${QTY_SCALE} decimals.`
          : `Discount "${text}" must be a positive amount with at most 2 decimals.`,
        'discount',
      ),
    );
    return;
  }
  let cents = value;
  // Slice 4 (c): a bare number under a header with no unit is an amount; say so, since it could be meant as %.
  if (!percent && /^(discount|discount value)?$/i.test(header.trim())) {
    warnings.push(
      `Discount ${trimmed} is read as an amount; write ${trimmed}% or name the column "Discount %" for a percentage.`,
    );
  }
  if (percent) {
    // subtotal × percent / 100, with the percent scaled by 10^4: divide by 10^6, half up.
    const product = subtotal * value;
    if (!Number.isSafeInteger(product)) {
      errors.push(tooLarge());
      return;
    }
    const whole = Math.floor(product / 1_000_000);
    const rest = product - whole * 1_000_000;
    cents = rest * 2 >= 1_000_000 ? whole + 1 : whole;
    if (rest !== 0) {
      warnings.push(
        `Discount ${trimmed} of ${(subtotal / 100).toFixed(2)} is imported as the amount ${(cents / 100).toFixed(2)} (rounded to the cent; the document shows an amount, not a percentage).`,
      );
    }
  }
  if (doc.lines.some((l) => l.taxRateId !== undefined)) {
    errors.push(
      err(
        'DISCOUNT_WITH_TAX',
        'A discount on a taxed document is not imported: the tax would be worked out before the discount. Import it without the tax code or without the discount.',
        'discount',
      ),
    );
    return;
  }
  if (cents > subtotal) {
    errors.push(
      err(
        'DISCOUNT_EXCEEDS_SUBTOTAL',
        `Discount ${(cents / 100).toFixed(2)} is more than the subtotal ${(subtotal / 100).toFixed(2)}.`,
        'discount',
      ),
    );
    return;
  }
  doc.discountCents = cents;
  doc.totalCents = subtotal - cents;
}

/** Engine rule for payment deposit (received) and payment (bills) accounts: cash, bank or other current asset. */
const PAYMENT_ACCOUNT_TYPES = new Set(['cash', 'bank', 'other-current-asset']);

/**
 * Slice 2: a payment received or bill payment. Each line applies an amount to one invoice (bill) of the
 * payment's customer (vendor); the open-balance check across the file runs in planTxnRows.
 */
function planPayment(
  resource: 'payments-received' | 'bill-payments',
  g: Group,
  h: Record<string, string>,
  ctx: Ctx,
  doc: TxnDoc,
  warnings: string[],
) {
  const errors = g.errors;
  const received = resource === 'payments-received';
  const contactName = received ? h.customer : h.vendor;
  const contact = contactName
    ? received
      ? ctx.customer(contactName)
      : ctx.vendor(contactName)
    : undefined;
  if (!contact) {
    errors.push(
      err(
        received ? 'CUSTOMER_NOT_FOUND' : 'VENDOR_NOT_FOUND',
        contactName
          ? `No ${received ? 'customer' : 'vendor'} named "${contactName}".`
          : `The ${received ? 'customer' : 'vendor'} is empty.`,
        received ? 'customer' : 'vendor',
      ),
    );
  }
  if (received) doc.customerId = contact?.id;
  else doc.vendorId = contact?.id;

  const accountField = received ? 'depositAccount' : 'paymentAccount';
  const accountName = h[accountField];
  const account = accountName ? ctx.account(accountName) : undefined;
  if (!account) {
    errors.push(
      err(
        received ? 'DEPOSIT_ACCOUNT_NOT_FOUND' : 'PAYMENT_ACCOUNT_NOT_FOUND',
        accountName
          ? `No account named "${accountName}".`
          : `${received ? 'Deposit to' : 'The payment account'} is empty.`,
        accountField,
      ),
    );
  } else if (!PAYMENT_ACCOUNT_TYPES.has(account.accountType)) {
    errors.push(
      err(
        received ? 'DEPOSIT_ACCOUNT_INVALID' : 'PAYMENT_ACCOUNT_INVALID',
        `"${account.fullName}" (${account.accountType}) cannot ${received ? 'receive' : 'pay'} this payment; use a bank, cash or other current asset account.`,
        accountField,
      ),
    );
  }
  if (received) doc.depositAccountId = account?.id;
  else doc.paymentAccountId = account?.id;
  if (h.refNo) doc.referenceNo = h.refNo;

  const seen = new Set<number>();
  let unapplied = 0;
  for (const r of g.rows) {
    const docNo = cellText(r.cells.doc);
    // Slice 3: a row that only gives the payment's total is not a line.
    if (!docNo && !cellText(r.cells.amount) && cellText(r.cells.total))
      continue;
    const amount = money(r.cells.amount, 'amount', r.row, errors);
    if (amount === null && !cellText(r.cells.amount)) {
      errors.push(
        err('AMOUNT_INVALID', `Row ${r.row}: the amount is empty.`, 'amount'),
      );
    } else if (amount !== null && amount <= 0) {
      errors.push(
        err(
          'AMOUNT_INVALID',
          `Row ${r.row}: the amount must be more than zero.`,
          'amount',
        ),
      );
    }
    let target: OpenDoc | undefined;
    if (!docNo) {
      // Slice 3: an amount without an invoice (bill) is kept unapplied on the payment.
      if (amount !== null && amount > 0) unapplied += amount;
    } else {
      target = resolveDoc(
        received ? 'invoice' : 'bill',
        docNo,
        contact,
        r.row,
        ctx,
        seen,
        'payment',
        errors,
      );
    }
    doc.lines.push({
      row: r.row,
      docId: target?.id,
      amountCents: amount ?? 0,
    });
    doc.totalCents += amount ?? 0;
  }
  // Slice 3: a total above the lines leaves the excess unapplied; below them is refused.
  if (h.total) {
    const total = money(h.total, 'total', g.rows[0].row, errors);
    if (total !== null && total < doc.totalCents) {
      errors.push(
        err(
          'PAYMENT_TOTAL_TOO_SMALL',
          `Total amount ${(total / 100).toFixed(2)} is less than the lines (${(doc.totalCents / 100).toFixed(2)}).`,
          'total',
        ),
      );
    } else if (total !== null) {
      unapplied += total - doc.totalCents;
      doc.totalCents = total;
    }
  }
  if (doc.totalCents <= 0 && !errors.length) {
    errors.push(
      err('TOTAL_NOT_POSITIVE', 'The payment total must be more than zero.'),
    );
  }
  doc.unappliedCents = unapplied;
  if (unapplied > 0) {
    warnings.push(
      received
        ? `${(unapplied / 100).toFixed(2)} is not applied to an invoice; it is kept as credit for the customer.`
        : `${(unapplied / 100).toFixed(2)} is not applied to a bill; it is kept as a prepayment to the vendor.`,
    );
  }
}

/**
 * Slice 4: currencies. Payments take their contact's currency: a `Currency` column naming another one is
 * CURRENCY_MISMATCH, and the exchange rate is checked and defaulted by the FX module (in the service). Other
 * types (expenses excepted: the expense import guards itself) are home-currency only: a foreign contact,
 * account or `Currency` is CURRENCY_NOT_SUPPORTED, since the engine would post them at rate 1.
 */
function checkCurrency(
  resource: TxnResource,
  g: Group,
  h: Record<string, string>,
  ctx: Ctx,
  doc: TxnDoc,
  warnings: string[],
) {
  if (resource === 'expenses') return;
  const { index } = ctx;
  const base = (index.baseCurrency || '').toUpperCase();
  if (!base) return;
  const given = (h.currency || '').trim().toUpperCase();
  const contactCcy = (id?: number) =>
    (id !== undefined && index.contactCurrencies?.get(id)?.toUpperCase()) ||
    base;
  if (isPaymentTxn(resource)) {
    const contactId = doc.customerId ?? doc.vendorId;
    if (contactId === undefined) return;
    const ccy = contactCcy(contactId);
    doc.currencyCode = ccy;
    if (given && given !== ccy) {
      g.errors.push({
        ...err(
          'CURRENCY_MISMATCH',
          `Currency ${given} is not the ${resource === 'payments-received' ? 'customer' : 'vendor'}'s currency (${ccy}).`,
          'currency',
        ),
        details: {
          field: 'currency_code',
          currency_code: given,
          allowed: [ccy],
        },
      });
    }
    const rate = (h.exchangeRate || '').trim();
    if (rate && ccy === base) {
      if (Number(rate) !== 1) {
        warnings.push(
          `Exchange rate ${rate} is ignored: this payment is in the home currency (${base}).`,
        );
      }
    } else if (rate) {
      if (!(Number(rate) > 0)) {
        g.errors.push(
          err(
            'INVALID_EXCHANGE_RATE',
            `Exchange rate "${rate}" must be a number greater than 0 (home currency per 1 ${ccy}).`,
            'exchangeRate',
          ),
        );
      } else doc.fileExchangeRate = rate;
    }
    if (g.rows.some((r) => cellText(r.cells.homeAmount))) {
      warnings.push(
        'The home currency amount column is not read; amounts are taken in the payment currency and converted at the exchange rate.',
      );
    }
    return;
  }
  const foreign: string[] = [];
  if (given && given !== base) foreign.push(`currency ${given}`);
  const contacts = [
    doc.customerId,
    doc.vendorId,
    ...doc.lines.map((l) => l.contactId),
  ];
  for (const id of contacts) {
    const ccy = contactCcy(id);
    if (id !== undefined && ccy !== base) {
      const c = [...index.customers, ...index.vendors].find((x) => x.id === id);
      foreign.push(`${c?.displayName ?? `contact #${id}`} (${ccy})`);
    }
  }
  const accounts = [doc.depositAccountId, ...doc.lines.map((l) => l.accountId)];
  for (const id of accounts) {
    const ccy = id !== undefined && index.accountCurrencies?.get(id);
    if (ccy && ccy.toUpperCase() !== base) {
      const a = index.accounts.find((x) => x.id === id);
      foreign.push(`${a?.fullName ?? `account #${id}`} (${ccy.toUpperCase()})`);
    }
  }
  if (foreign.length) {
    g.errors.push(
      err(
        'CURRENCY_NOT_SUPPORTED',
        `Only home-currency (${base}) ${LABEL[resource]}s can be imported; this one uses ${[...new Set(foreign)].join(', ')}.`,
        'currency',
      ),
    );
  }
}

const LABEL: Record<TxnResource, string> = {
  'journal-entries': 'journal entry',
  expenses: 'expense',
  estimates: 'estimate',
  'sales-receipts': 'sales receipt',
  'credit-memos': 'credit memo',
  'payments-received': 'payment',
  'bill-payments': 'bill payment',
  'vendor-credits': 'vendor credit',
};

/** Slice 2: the key of a journal without a number (date, total and a hash of its lines). */
function journalKey(doc: TxnDoc): string {
  const lines = doc.lines
    .map((l) =>
      [
        l.accountId ?? '',
        l.debitCents ?? 0,
        l.creditCents ?? 0,
        l.contactId ?? '',
      ].join(':'),
    )
    .join('|');
  const hash = createHash('sha1').update(lines).digest('hex').slice(0, 16);
  return `je:${doc.date}:${doc.totalCents}:${hash}`;
}

/**
 * A journal without a number, when the engine's auto-numbering is off (or its next number is taken): a
 * stable number derived from the journal's key, so re-importing the same file gives the same number.
 */
export function importJournalNumber(key: string): string {
  const hash = createHash('sha1').update(key).digest('hex').slice(0, 10);
  return `IMP-${hash.toUpperCase()}`;
}

interface Planned {
  g: Group;
  h: Record<string, string>;
  doc: TxnDoc;
  warnings: string[];
  key: string;
  entityId?: number;
  /** Slice 3: the number auto-numbering will give a new journal without one (preview only). */
  autoNumber?: string;
}

/** Groups, validates and plans every transaction of a sheet. */
export function planTxnRows(
  resource: TxnResource,
  rows: QboSheetRow[],
  index: TxnIndex,
  columns: Record<string, string> = {},
): TxnPlannedRow[] {
  const docsByNumber = new Map<string, OpenDoc[]>();
  for (const d of index.openDocs || []) {
    const k = lower(d.number);
    docsByNumber.set(k, [...(docsByNumber.get(k) || []), d]);
  }
  const taxByCode = new Map<
    string,
    NonNullable<TxnIndex['taxRates']>[number]
  >();
  const taxByName = new Map<
    string,
    NonNullable<TxnIndex['taxRates']>[number]
  >();
  for (const t of (index.taxRates || []).filter((t) => t.active !== false)) {
    taxByCode.set(lower(t.code), t);
    taxByName.set(lower(t.name), t);
  }
  const ctx: Ctx = {
    index,
    account: byName(index.accounts, (a) => a.name),
    customer: byName(index.customers, (c) => c.displayName),
    vendor: byName(index.vendors, (c) => c.displayName),
    item: (() => {
      const m = new Map(index.items.map((i) => [lower(i.name), i]));
      return (name: string) => m.get(lower(name));
    })(),
    taxRate: (text) => taxByCode.get(lower(text)) ?? taxByName.get(lower(text)),
    openDocs: (number) => docsByNumber.get(lower(number)) || [],
    columns,
  };
  const seenKeys = new Set<string>();
  const journalKeys = new Map<string, number>();
  const planned: Planned[] = groupTxnRows(resource, rows).map((g) => {
    const warnings: string[] = [];
    const h = headerValues(resource, g);
    const date = h.date ? parseQboDate(h.date) : null;
    if (!date) {
      g.errors.push(
        err(
          'DATE_INVALID',
          h.date ? `"${h.date}" is not a date.` : 'The date is empty.',
          'date',
        ),
      );
    }
    const doc: TxnDoc = {
      number: g.num || undefined,
      date: date || '',
      memo: h.memo || undefined,
      lines: [],
      totalCents: 0,
    };
    if (resource === 'journal-entries') planJournal(g, h, ctx, doc, warnings);
    else if (resource === 'expenses') planExpense(g, h, ctx, doc, warnings);
    else if (isPaymentTxn(resource))
      planPayment(resource, g, h, ctx, doc, warnings);
    else planSales(resource, g, h, ctx, doc, warnings);
    checkDoc(doc, ctx, g.errors);
    checkCurrency(resource, g, h, ctx, doc, warnings);
    if (
      resource === 'journal-entries' &&
      g.num &&
      RESERVED_NUMBERS.has(lower(g.num))
    ) {
      g.errors.push(
        err(
          'NUMBER_RESERVED',
          `"${g.num}" is reserved for the opening-balance journal; use another journal number.`,
          'num',
        ),
      );
    }

    let key: string;
    if (g.num) key = g.num;
    else if (resource === 'journal-entries') {
      // Identical journals in one file are distinct entries: the n-th gets "#n", stable across re-imports.
      const base = journalKey(doc);
      const n = (journalKeys.get(base) || 0) + 1;
      journalKeys.set(base, n);
      key = n > 1 ? `${base}#${n}` : base;
      // Auto-numbering on: the engine's next journal number is taken at commit (see the service). A
      // journal already imported keeps the number it got, so an edit sends none.
      if (index.journalAutoNumber === false && !index.links.has(key))
        doc.number = importJournalNumber(key);
    } else if (isPaymentTxn(resource)) {
      key = [
        doc.date,
        h.customer || h.vendor || '',
        h.depositAccount || h.paymentAccount || '',
        h.refNo || '',
        (doc.totalCents / 100).toFixed(2),
      ].join('|');
    } else {
      key = [
        doc.date,
        h.payee || '',
        h.paymentAccount || '',
        (doc.totalCents / 100).toFixed(2),
      ].join('|');
    }
    if (seenKeys.has(lower(key))) {
      g.errors.push(
        err(
          'DUPLICATE_KEY',
          `Another ${LABEL[resource]} in this file has the same date, name, account and total; give each a number.`,
        ),
      );
    }
    seenKeys.add(lower(key));

    const entityId = index.links.get(key);
    const number = g.num || doc.number;
    if (number && entityId === undefined) {
      const owner = index.documentNumbers.get(lower(number));
      if (owner !== undefined) {
        g.errors.push(
          err(
            'DOCUMENT_NUMBER_EXISTS',
            `Number ${number} is already used by a ${LABEL[resource]} that was not imported from this source.`,
            'num',
          ),
        );
      }
    }
    if (
      resource !== 'estimates' &&
      date &&
      index.openingBalanceDate &&
      date <= index.openingBalanceDate
    ) {
      warnings.push(
        `Dated on or before the opening balance date (${index.openingBalanceDate}); balances may be counted twice.`,
      );
    }
    // Slice 4 (e): only on payments without errors (an unresolved document would look unnamed).
    if (isPaymentTxn(resource) && entityId !== undefined && !g.errors.length) {
      checkAppliedSinceImport(resource, g, doc, entityId, index);
    }
    return { g, h, doc, warnings, key, entityId };
  });

  if (isPaymentTxn(resource)) checkOpenBalances(resource, planned, index);
  if (resource === 'credit-memos' || resource === 'vendor-credits') {
    checkCreditApplications(resource, planned, index);
  }
  if (resource === 'journal-entries') reserveJournalNumbers(planned, index);

  return planned.map(({ g, h, doc, warnings, key, entityId, autoNumber }) => {
    const errors = g.errors;
    return {
      row: g.rows[0].row,
      rows: g.rows.map((r) => r.row),
      key,
      action: errors.length
        ? null
        : entityId !== undefined
          ? 'update'
          : 'create',
      ...(entityId !== undefined ? { entityId } : {}),
      errors,
      warnings,
      data: {
        number: doc.number ?? autoNumber ?? null,
        date: doc.date || h.date || null,
        name: h.customer || h.payee || h.vendor || null,
        lines: g.rows.length,
        totalCents: doc.totalCents,
        ...(doc.memo ? { memo: doc.memo } : {}),
        ...(doc.discountCents ? { discountCents: doc.discountCents } : {}),
        ...(doc.unappliedCents ? { unappliedCents: doc.unappliedCents } : {}),
        ...(doc.currencyCode ? { currencyCode: doc.currencyCode } : {}),
        ...(doc.applications?.length
          ? {
              appliedCents: doc.applications.reduce(
                (a, x) => a + x.amountCents,
                0,
              ),
            }
          : {}),
      },
      doc: errors.length ? undefined : doc,
    };
  });
}

/**
 * Slice 2: a payment never exceeds the open balance. Per invoice (bill), the amounts applied by the valid
 * payments of the file, in file order, must fit in its due amount plus what the payments being re-imported
 * already apply to it (their edit replaces those amounts). Slice 3: a linked payment refused by this check is
 * not edited, so what it applies today stays applied; the check repeats without its allowance until no new
 * linked payment is refused (the refused set only grows, so this ends).
 */
export function checkOpenBalances(
  resource: 'payments-received' | 'bill-payments',
  planned: Array<{ g: Group; doc: TxnDoc; entityId?: number }>,
  index: TxnIndex,
) {
  const before = planned.map((p) => p.g.errors.length);
  const withoutAllowance = new Set<number>();
  for (;;) {
    planned.forEach((p, i) => (p.g.errors.length = before[i]));
    openBalancePass(resource, planned, index, before, withoutAllowance);
    const refused = planned.filter(
      (p, i) =>
        p.entityId !== undefined &&
        p.g.errors.length > before[i] &&
        !withoutAllowance.has(p.entityId),
    );
    if (!refused.length) return;
    for (const p of refused) withoutAllowance.add(p.entityId as number);
  }
}

function openBalancePass(
  resource: 'payments-received' | 'bill-payments',
  planned: Array<{ g: Group; doc: TxnDoc; entityId?: number }>,
  index: TxnIndex,
  before: number[],
  withoutAllowance: Set<number>,
) {
  const remaining = new Map<number, number>();
  for (const d of index.openDocs || []) remaining.set(d.id, d.dueCents);
  planned.forEach((p, i) => {
    // A refused payment is not re-imported, so what it applies today stays applied.
    if (p.entityId === undefined || before[i]) return;
    if (withoutAllowance.has(p.entityId)) return;
    for (const [docId, c] of index.appliedByLinked?.get(p.entityId) || []) {
      remaining.set(docId, (remaining.get(docId) ?? 0) + c);
    }
  });
  const numbers = new Map((index.openDocs || []).map((d) => [d.id, d.number]));
  for (const p of planned) {
    if (p.g.errors.length) continue;
    const over: RowError[] = [];
    for (const l of p.doc.lines) {
      if (l.docId === undefined) continue;
      const left = remaining.get(l.docId) ?? 0;
      if (l.amountCents > left) {
        over.push(
          err(
            'PAYMENT_EXCEEDS_BALANCE',
            `Row ${l.row}: ${(l.amountCents / 100).toFixed(2)} is more than the ${(left / 100).toFixed(2)} still open on ${resource === 'payments-received' ? 'invoice' : 'bill'} ${numbers.get(l.docId)}.`,
            'amount',
          ),
        );
      }
    }
    if (over.length) {
      p.g.errors.push(...over);
      continue;
    }
    for (const l of p.doc.lines) {
      if (l.docId === undefined) continue;
      remaining.set(l.docId, (remaining.get(l.docId) ?? 0) - l.amountCents);
    }
  }
}

/**
 * Slice 3: a linked payment that has since been applied in the app to an invoice (bill) the file does not
 * name is refused: the re-import's edit would remove that application.
 */
function checkAppliedSinceImport(
  resource: 'payments-received' | 'bill-payments',
  g: Group,
  doc: TxnDoc,
  entityId: number,
  index: TxnIndex,
) {
  const named = new Set(doc.lines.map((l) => l.docId));
  const numbers = new Map((index.openDocs || []).map((d) => [d.id, d.number]));
  const label = resource === 'payments-received' ? 'invoice' : 'bill';
  for (const docId of (
    index.appliedByLinked?.get(entityId) || new Map()
  ).keys()) {
    if (named.has(docId)) continue;
    g.errors.push(
      err(
        'PAYMENT_APPLIED_SINCE_IMPORT',
        `This payment was applied to ${label} ${numbers.get(docId) ?? `#${docId}`} after it was imported; re-importing it would undo that. Leave it out of the file, or name that ${label} with its amount.`,
      ),
    );
  }
}

/**
 * Slice 3: credits applied in the file. Each credit's applications (plus what it already applies to
 * documents the file does not name) fit in its total, and per invoice (bill) what the file still has to
 * apply fits in its due amount, in file order. A re-import leaves an equal application alone and refuses a
 * changed one.
 */
export function checkCreditApplications(
  resource: 'credit-memos' | 'vendor-credits',
  planned: Array<{ g: Group; doc: TxnDoc; entityId?: number }>,
  index: TxnIndex,
) {
  const label = resource === 'credit-memos' ? 'invoice' : 'bill';
  const remaining = new Map<number, number>();
  const numbers = new Map<number, string>();
  for (const d of index.openDocs || []) {
    remaining.set(d.id, d.dueCents);
    numbers.set(d.id, d.number);
  }
  for (const p of planned) {
    const apps = p.doc.applications || [];
    if (p.g.errors.length || !apps.length) continue;
    const existing =
      p.entityId !== undefined
        ? index.appliedByLinked?.get(p.entityId) || new Map<number, number>()
        : new Map<number, number>();
    const errors: RowError[] = [];
    const named = new Set(apps.map((a) => a.docId));
    // Slice 4 (d): what was refunded from a re-imported credit is no longer available to apply.
    const refunded =
      p.entityId !== undefined
        ? (index.refundedByLinked?.get(p.entityId) ?? 0)
        : 0;
    let total = refunded;
    for (const [docId, c] of existing) if (!named.has(docId)) total += c;
    for (const a of apps) {
      total += a.amountCents;
      const already = existing.get(a.docId) ?? 0;
      if (already && already !== a.amountCents) {
        errors.push(
          err(
            'CREDIT_APPLICATION_CHANGED',
            `Row ${a.row}: this credit already applies ${(already / 100).toFixed(2)} to ${label} ${numbers.get(a.docId)}; change that in the app, not by re-importing.`,
            'applyAmount',
          ),
        );
        continue;
      }
      a.toApplyCents = already ? 0 : a.amountCents;
      const left = remaining.get(a.docId) ?? 0;
      if (a.toApplyCents > left) {
        errors.push(
          err(
            'CREDIT_EXCEEDS_BALANCE',
            `Row ${a.row}: ${(a.amountCents / 100).toFixed(2)} is more than the ${(left / 100).toFixed(2)} still open on ${label} ${numbers.get(a.docId)}.`,
            'applyAmount',
          ),
        );
      }
    }
    if (total > p.doc.totalCents) {
      errors.push(
        err(
          'CREDIT_EXCEEDS_TOTAL',
          `The credit applies ${((total - refunded) / 100).toFixed(2)}${refunded ? ` and ${(refunded / 100).toFixed(2)} was refunded from it` : ''}, more than its total of ${(p.doc.totalCents / 100).toFixed(2)}.`,
          'applyAmount',
        ),
      );
    }
    if (errors.length) {
      p.g.errors.push(...errors);
      continue;
    }
    for (const a of apps) {
      remaining.set(a.docId, (remaining.get(a.docId) ?? 0) - a.toApplyCents);
    }
  }
}

/**
 * Slice 3: the dry run reserves journal auto-numbers. In commit order, each new journal without a number gets
 * the engine's next number (its IMP- number when that one is taken), and the engine advances the number for
 * every new journal, numbered or not. A later journal whose own number was reserved is refused.
 */
function reserveJournalNumbers(planned: Planned[], index: TxnIndex) {
  if (index.journalAutoNumber === false || !index.journalNextNumber) return;
  let next = index.journalNextNumber;
  const used = new Map<string, number>();
  const taken = (n: string) =>
    index.documentNumbers.has(lower(n)) || used.has(lower(n));
  for (const p of planned) {
    if (p.g.errors.length || p.entityId !== undefined) continue;
    if (p.g.num) {
      const row = used.get(lower(p.g.num));
      if (row !== undefined) {
        p.g.errors.push(
          err(
            'DOCUMENT_NUMBER_EXISTS',
            `Number ${p.g.num} will be given by auto-numbering to the journal entry on row ${row}; use another number.`,
            'num',
          ),
        );
        continue;
      }
      used.set(lower(p.g.num), p.g.rows[0].row);
    } else {
      const number = taken(next) ? importJournalNumber(p.key) : next;
      if (number !== next && taken(number)) {
        p.g.errors.push(
          err(
            'DOCUMENT_NUMBER_EXISTS',
            `Number ${number} is already used by a journal entry that was not imported from this source.`,
            'num',
          ),
        );
        continue;
      }
      p.autoNumber = number;
      used.set(lower(number), p.g.rows[0].row);
    }
    next = transactionIncrement(next);
  }
}
