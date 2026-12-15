import { ACCOUNT_TYPES } from '@/constants/accounts';
import { SUPPORTED_EXPENSE_PAYMENT_ACCOUNT_TYPES } from '@/modules/Expenses/constants';
import { IndexAccount, IndexContact } from './QboPlanner';
import { RowError } from './QboRows';
import { QboSheetRow } from './QboSheet';
import { TXN_HEADER_FIELDS, TxnResource, isSalesTxn } from './QboTxnColumns';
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
  items: Array<{ id: number; name: string; sellable: boolean }>;
  /** lower-cased document number -> document id (journal, estimate, receipt or credit note numbers). */
  documentNumbers: Map<string, number>;
  /** Date of the M2 opening-balance journal, if posted. */
  openingBalanceDate: string | null;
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
  lines: TxnLine[];
  totalCents: number;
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

interface Group {
  num: string;
  rows: QboSheetRow[];
  errors: RowError[];
}

/** One transaction per number; a row without number and date continues the transaction above it. */
export function groupTxnRows(
  resource: TxnResource,
  rows: QboSheetRow[],
): Group[] {
  const groups: Group[] = [];
  const byNum = new Map<string, Group>();
  const lineField = isSalesTxn(resource) ? 'item' : 'account';
  let current: Group | null = null;
  for (const r of rows) {
    const num = cellText(r.cells.num);
    const date = cellText(r.cells.date);
    if (!num && !date) {
      const isSubtotal =
        !cellText(r.cells[lineField]) && !cellText(r.cells.description);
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
    current = { num, rows: [r], errors: [] };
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

interface Ctx {
  index: TxnIndex;
  account: (name: string) => IndexAccount | undefined;
  customer: (name: string) => IndexContact | undefined;
  vendor: (name: string) => IndexContact | undefined;
  item: (name: string) => TxnIndex['items'][number] | undefined;
}

function planJournal(
  g: Group,
  h: Record<string, string>,
  ctx: Ctx,
  doc: TxnDoc,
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
  if (!g.num) {
    errors.push(
      err('NUMBER_REQUIRED', 'A journal entry needs a journal number.', 'num'),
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
      if (c && v && c.id !== v.id) {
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
      const needsVendor = account?.accountType === 'accounts-payable';
      contactId = needsVendor ? (v ?? c)?.id : (c ?? v)?.id;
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
    doc.lines.push({
      row: r.row,
      accountId: account?.id,
      contactId,
      description: cellText(r.cells.description) || undefined,
      debitCents: debit > 0 ? debit : 0,
      creditCents: credit > 0 ? credit : 0,
      amountCents: debit > 0 ? debit : credit,
    });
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
    doc.lines.push({
      row: r.row,
      accountId: account?.id,
      description: cellText(r.cells.description) || undefined,
      amountCents: amount ?? 0,
    });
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
  const customer = h.customer ? ctx.customer(h.customer) : undefined;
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
  let taxWarned = false;
  for (const r of g.rows) {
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
    } else if (!item.sellable) {
      errors.push(
        err(
          'ITEM_NOT_SELLABLE',
          `Row ${r.row}: "${item.name}" is not sold.`,
          'item',
        ),
      );
    }
    if (
      !taxWarned &&
      !NO_TAX.has(lower(cellText(r.cells.tax)).replace(/[.$]/g, ''))
    ) {
      warnings.push(
        'Sales tax columns are not imported; lines are imported without tax.',
      );
      taxWarned = true;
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
      if (product % QTY_ONE !== 0) {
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
      if (scaled % (qty as number) !== 0) {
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
    doc.lines.push({
      row: r.row,
      itemId: item?.id,
      description: cellText(r.cells.description) || undefined,
      qtyUnits: qty as number,
      rateCents: rateCents ?? 0,
      amountCents: amountCents ?? 0,
    });
    doc.totalCents += amountCents ?? 0;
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

const LABEL: Record<TxnResource, string> = {
  'journal-entries': 'journal entry',
  expenses: 'expense',
  estimates: 'estimate',
  'sales-receipts': 'sales receipt',
  'credit-memos': 'credit memo',
};

/** Groups, validates and plans every transaction of a sheet. */
export function planTxnRows(
  resource: TxnResource,
  rows: QboSheetRow[],
  index: TxnIndex,
): TxnPlannedRow[] {
  const ctx: Ctx = {
    index,
    account: byName(index.accounts, (a) => a.name),
    customer: byName(index.customers, (c) => c.displayName),
    vendor: byName(index.vendors, (c) => c.displayName),
    item: (() => {
      const m = new Map(index.items.map((i) => [lower(i.name), i]));
      return (name: string) => m.get(lower(name));
    })(),
  };
  const seenKeys = new Set<string>();
  return groupTxnRows(resource, rows).map((g) => {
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
    if (resource === 'journal-entries') planJournal(g, h, ctx, doc);
    else if (resource === 'expenses') planExpense(g, h, ctx, doc);
    else planSales(resource, g, h, ctx, doc, warnings);

    const key =
      g.num ||
      [
        doc.date,
        h.payee || '',
        h.paymentAccount || '',
        (doc.totalCents / 100).toFixed(2),
      ].join('|');
    if (seenKeys.has(lower(key))) {
      g.errors.push(
        err(
          'DUPLICATE_KEY',
          `Another ${LABEL[resource]} in this file has the same date, payee, account and total; give each a Ref no.`,
        ),
      );
    }
    seenKeys.add(lower(key));

    const entityId = index.links.get(key);
    if (g.num && entityId === undefined) {
      const owner = index.documentNumbers.get(lower(g.num));
      if (owner !== undefined) {
        g.errors.push(
          err(
            'DOCUMENT_NUMBER_EXISTS',
            `Number ${g.num} is already used by a ${LABEL[resource]} that was not imported from this source.`,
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
        number: doc.number ?? null,
        date: doc.date || h.date || null,
        name: h.customer || h.payee || null,
        lines: g.rows.length,
        total: (doc.totalCents / 100).toFixed(2),
        ...(doc.memo ? { memo: doc.memo } : {}),
      },
      doc: errors.length ? undefined : doc,
    };
  });
}
