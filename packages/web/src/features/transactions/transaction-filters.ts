/**
 * One row type for the Sales and Expense transaction lists (spec 4.5, 4.6), mappers from the domain summaries,
 * and the list filters (Type, Status, Date, contact, search). Pure; dates are `YYYY-MM-DD`, money integer cents.
 */
import type {
  BillPaymentSummary,
  BillSummary,
  ExpenseSummary,
  InvoiceSummary,
  PaymentSummary,
  PurchaseOrderSummary,
} from '@/data/types';
import type { CreditMemoSummary, RefundReceiptSummary, SalesReceiptSummary } from '@/data/sales-forms';
import { invoiceStatus, type StatusTone } from '@/features/invoices/invoice-schema';
import { addDays, todayIso } from '@/lib/dates';
import type { Cents } from '@/lib/money';
import type { DocFxFields } from '@/data/types';
import type { TxnFx } from './txn-fx';

export type TxnKind =
  | 'invoice'
  | 'payment'
  | 'sales-receipt'
  | 'refund-receipt'
  | 'credit-memo'
  | 'expense'
  | 'bill'
  | 'bill-payment'
  | 'purchase-order';
export type TxnStatusKey = 'open' | 'overdue' | 'paid';

/** Where a row opens: an existing form, or the contact page when the type has no edit form yet. */
export type TxnLink =
  | { to: '/invoices/$id'; id: string }
  | { to: '/expenses/$id'; id: string }
  | { to: '/bills/$id'; id: string }
  | { to: '/purchase-orders/$id'; id: string }
  | { to: '/customers/$id'; id: string }
  | { to: '/vendors/$id'; id: string }
  | { to: '/payments/$id'; id: string }
  | { to: '/sales-receipts/$id'; id: string }
  | { to: '/refund-receipts/$id'; id: string }
  | { to: '/credit-memos/$id'; id: string }
  | { to: '/vendor-credits/$id'; id: string }
  | { to: '/bill-payments/$id'; id: string };

export interface TxnRow {
  /** Unique across kinds (`kind:id`). */
  key: string;
  id: string;
  kind: TxnKind;
  /** QBO type label. */
  type: string;
  date: string;
  /** Due date for invoices and bills. */
  dueDate: string | null;
  no: string;
  contactId: string;
  contactName: string;
  /** Category (expenses) or payment account (bill payments); '' otherwise. */
  category: string;
  amount: Cents;
  /** Open balance (invoices and bills); 0 otherwise. */
  balance: Cents;
  status: { key: TxnStatusKey; label: string; tone: StatusTone };
  link: TxnLink;
  /** M8-FX slice 4: the document's currency and stored rate when the engine sent them (see `txn-fx.ts`). */
  doc?: DocFxFields;
  /** M8-FX slice 4: foreign amount + home equivalent, set by `withFx` for foreign documents only. */
  fx?: TxnFx;
}

export const TYPE_LABEL: Record<TxnKind, string> = {
  invoice: 'Invoice',
  payment: 'Payment',
  'sales-receipt': 'Sales Receipt',
  'refund-receipt': 'Refund Receipt',
  'credit-memo': 'Credit Memo',
  expense: 'Expense',
  bill: 'Bill',
  'bill-payment': 'Bill Payment',
  'purchase-order': 'Purchase Order',
};

/** Only the currency keys the summary carries (none for home rows from older builds). */
const docOf = (d: DocFxFields): { doc?: DocFxFields } =>
  d.currency || d.exchangeRate
    ? {
        doc: {
          ...(d.currency ? { currency: d.currency } : {}),
          ...(d.exchangeRate ? { exchangeRate: d.exchangeRate } : {}),
        },
      }
    : {};

const CLOSED = { key: 'paid' as const, label: 'Closed', tone: 'neutral' as const };

export function invoiceRow(i: InvoiceSummary, today = todayIso()): TxnRow {
  const s = invoiceStatus(i, today);
  const key: TxnStatusKey = i.balance <= 0 ? 'paid' : i.dueDate < today ? 'overdue' : 'open';
  return {
    key: `invoice:${i.id}`,
    id: i.id,
    kind: 'invoice',
    type: TYPE_LABEL.invoice,
    date: i.invoiceDate,
    dueDate: i.dueDate,
    no: i.invoiceNo,
    contactId: i.customerId,
    contactName: i.customerName,
    category: '',
    amount: i.total,
    balance: Math.max(0, i.balance),
    status: { key, label: s.label, tone: s.tone },
    link: { to: '/invoices/$id', id: i.id },
    ...docOf(i),
  };
}

/** A payment still holding credit shows it as a negative open balance (customer page and All sales). */
export function paymentBalance(p: PaymentSummary): { balance: Cents; status: TxnRow['status'] } {
  const unapplied = p.unapplied ?? 0;
  if (unapplied <= 0) return { balance: 0, status: CLOSED };
  const label = unapplied >= p.amount ? 'Unapplied' : 'Partially applied';
  return { balance: -unapplied, status: { key: 'open', label, tone: 'info' } };
}

export function paymentRow(p: PaymentSummary, customerNames: Map<string, string>): TxnRow {
  return {
    key: `payment:${p.id}`,
    id: p.id,
    kind: 'payment',
    type: TYPE_LABEL.payment,
    date: p.paymentDate,
    dueDate: null,
    no: p.paymentNo,
    contactId: p.customerId,
    contactName: customerNames.get(p.customerId) ?? '',
    category: '',
    amount: p.amount,
    ...paymentBalance(p),
    link: { to: '/payments/$id', id: p.id },
    ...docOf(p),
  };
}

const VOIDED = { key: 'paid' as const, label: 'Voided', tone: 'neutral' as const };

/** P4c: a sales receipt is paid in full when saved (open balance 0). */
export function salesReceiptRow(s: SalesReceiptSummary): TxnRow {
  return {
    key: `sales-receipt:${s.id}`,
    id: s.id,
    kind: 'sales-receipt',
    type: TYPE_LABEL['sales-receipt'],
    date: s.date,
    dueDate: null,
    no: s.number,
    contactId: s.customerId,
    contactName: s.customerName,
    category: '',
    amount: s.voided ? 0 : s.total,
    balance: 0,
    status: s.voided ? VOIDED : { key: 'paid', label: 'Paid', tone: 'positive' },
    link: { to: '/sales-receipts/$id', id: s.id },
    ...docOf(s),
  };
}

/** P4c (D2): a refund receipt is one row (its credit memo and refund are not listed apart); money out, so negative. */
export function refundReceiptRow(r: RefundReceiptSummary): TxnRow {
  return {
    key: `refund-receipt:${r.id}`,
    id: r.id,
    kind: 'refund-receipt',
    type: TYPE_LABEL['refund-receipt'],
    date: r.date,
    dueDate: null,
    no: r.number,
    contactId: r.customerId,
    contactName: r.customerName,
    category: '',
    amount: r.voided ? 0 : -r.total,
    balance: 0,
    status: r.voided ? VOIDED : CLOSED,
    link: { to: '/refund-receipts/$id', id: r.id },
  };
}

/** A credit memo: negative amount, its remaining credit as a negative open balance. Opens the credit memo form. */
export function creditMemoRow(c: CreditMemoSummary): TxnRow {
  const open = !c.voided && c.remaining > 0;
  return {
    key: `credit-memo:${c.id}`,
    id: c.id,
    kind: 'credit-memo',
    type: TYPE_LABEL['credit-memo'],
    date: c.date,
    dueDate: null,
    no: c.number,
    contactId: c.customerId,
    contactName: c.customerName,
    category: '',
    amount: c.voided ? 0 : -c.total,
    balance: open ? -c.remaining : 0,
    status: c.voided ? VOIDED : open ? { key: 'open', label: 'Unapplied', tone: 'info' } : CLOSED,
    link: { to: '/credit-memos/$id', id: c.id },
    ...docOf(c),
  };
}

export function expenseRow(e: ExpenseSummary): TxnRow {
  return {
    key: `expense:${e.id}`,
    id: e.id,
    kind: 'expense',
    type: TYPE_LABEL.expense,
    date: e.paymentDate,
    dueDate: null,
    no: e.refNo,
    contactId: e.payeeId,
    contactName: e.payeeName,
    category: e.category,
    amount: e.total,
    balance: 0,
    status: { key: 'paid', label: 'Paid', tone: 'positive' },
    link: { to: '/expenses/$id', id: e.id },
  };
}

export function billRow(b: BillSummary, today = todayIso()): TxnRow {
  const paid = b.total > 0 && b.balance <= 0;
  const overdue = !paid && b.dueDate < today;
  const status: TxnRow['status'] = paid
    ? { key: 'paid', label: 'Paid', tone: 'positive' }
    : overdue
      ? { key: 'overdue', label: 'Overdue', tone: 'danger' }
      : b.paid > 0
        ? { key: 'open', label: 'Partially paid', tone: 'info' }
        : { key: 'open', label: 'Open', tone: 'neutral' };
  return {
    key: `bill:${b.id}`,
    id: b.id,
    kind: 'bill',
    type: TYPE_LABEL.bill,
    date: b.billDate,
    dueDate: b.dueDate,
    no: b.billNo,
    contactId: b.vendorId,
    contactName: b.vendorName,
    category: '',
    amount: b.total,
    balance: Math.max(0, b.balance),
    status,
    link: { to: '/bills/$id', id: b.id },
    ...docOf(b),
  };
}

export function billPaymentRow(p: BillPaymentSummary): TxnRow {
  return {
    key: `bill-payment:${p.id}`,
    id: p.id,
    kind: 'bill-payment',
    type: TYPE_LABEL['bill-payment'],
    date: p.paymentDate,
    dueDate: null,
    no: p.paymentNo,
    contactId: p.vendorId,
    contactName: p.vendorName,
    category: p.paymentAccountName,
    amount: p.amount,
    balance: 0,
    status: CLOSED,
    link: { to: '/bill-payments/$id', id: p.id },
    ...docOf(p),
  };
}

/** M7-3c: a purchase order (non-posting); Open while anything remains to receive, else Closed. */
export function purchaseOrderRow(po: PurchaseOrderSummary): TxnRow {
  return {
    key: `purchase-order:${po.id}`,
    id: po.id,
    kind: 'purchase-order',
    type: TYPE_LABEL['purchase-order'],
    date: po.poDate,
    dueDate: null,
    no: po.poNumber,
    contactId: po.vendorId,
    contactName: po.vendorName,
    category: '',
    amount: po.total,
    balance: 0,
    status: po.status === 'open' ? { key: 'open', label: 'Open', tone: 'info' } : CLOSED,
    link: { to: '/purchase-orders/$id', id: po.id },
    // M8-FX slice 4: its own currency only (never the vendor's), so `txn-fx` treats a blank one as home.
    ...(po.currencyCode ? { doc: { currency: po.currencyCode.toUpperCase() } } : {}),
  };
}

export type DateRange = 'all' | 'today' | 'this-month' | 'last-30' | 'this-year' | 'last-365';

export const DATE_RANGES: [DateRange, string][] = [
  ['all', 'All dates'],
  ['today', 'Today'],
  ['this-month', 'This month'],
  ['last-30', 'Last 30 days'],
  ['this-year', 'This year'],
  ['last-365', 'Last 365 days'],
];

/** First day the range includes (inclusive), or null for all dates. Ranges end today. */
export function rangeStart(range: DateRange, today = todayIso()): string | null {
  switch (range) {
    case 'all':
      return null;
    case 'today':
      return today;
    case 'this-month':
      return `${today.slice(0, 7)}-01`;
    case 'last-30':
      return addDays(today, -30);
    case 'this-year':
      return `${today.slice(0, 4)}-01-01`;
    case 'last-365':
      return addDays(today, -365);
  }
}

export interface TxnFilter {
  /** Kinds to show; empty = all. */
  kinds: TxnKind[];
  status: 'all' | TxnStatusKey;
  date: DateRange;
  /** Contact id; '' = everyone. */
  contactId: string;
  search: string;
}

export const NO_FILTER: TxnFilter = { kinds: [], status: 'all', date: 'all', contactId: '', search: '' };

/** Applies the filters and sorts newest first (then by number, descending). */
export function filterTransactions(rows: TxnRow[], f: TxnFilter, today = todayIso()): TxnRow[] {
  const from = rangeStart(f.date, today);
  const s = f.search.trim().toLowerCase();
  return rows
    .filter(
      (r) =>
        (f.kinds.length === 0 || f.kinds.includes(r.kind)) &&
        (f.status === 'all' || r.status.key === f.status) &&
        (!from || (r.date >= from && r.date <= today)) &&
        (!f.contactId || r.contactId === f.contactId) &&
        (!s ||
          r.no.toLowerCase().includes(s) ||
          r.contactName.toLowerCase().includes(s) ||
          r.category.toLowerCase().includes(s) ||
          r.type.toLowerCase().includes(s)),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.no.localeCompare(a.no, undefined, { numeric: true }));
}

/**
 * Sales money bar figures (spec 4.5): Unpaid Overdue / Open invoices, Paid in the last 30 days. Always in home
 * currency: a foreign invoice (M8-FX, `withFx`) counts with its home equivalent; without a stored rate it is left
 * out and counted in `unconverted` (the bar says "N not converted").
 */
export function salesMoneyBar(rows: TxnRow[], today = todayIso()) {
  const invoices = rows.filter((r) => r.kind === 'invoice');
  const sum = (xs: TxnRow[], pick: (r: TxnRow) => number) => xs.reduce((s, r) => s + pick(r), 0);
  const overdue = invoices.filter((r) => r.status.key === 'overdue');
  const open = invoices.filter((r) => r.status.key === 'open');
  const paid = invoices.filter((r) => inSalesSegment(r, 'paid', today));
  const unconverted = (xs: TxnRow[], pick: (r: TxnRow) => Cents | null) =>
    xs.filter((r) => r.fx && pick(r) === null).length;
  return {
    overdue: {
      amount: sum(overdue, balanceOf),
      count: overdue.length,
      unconverted: unconverted(overdue, (r) => r.fx!.homeBalance),
    },
    open: {
      amount: sum(open, balanceOf),
      count: open.length,
      unconverted: unconverted(open, (r) => r.fx!.homeBalance),
    },
    paid: {
      amount: sum(paid, amountOf),
      count: paid.length,
      unconverted: unconverted(paid, (r) => r.fx!.home),
    },
  };
}

const amountOf = (r: TxnRow): Cents => (r.fx ? (r.fx.home ?? 0) : r.amount);
const balanceOf = (r: TxnRow): Cents => (r.fx ? (r.fx.homeBalance ?? 0) : r.balance);

export type SalesSegment = 'overdue' | 'open' | 'paid';

/** Rows a money-bar segment selects (invoices only; "paid" = paid invoices dated in the last 30 days). */
export function inSalesSegment(r: TxnRow, seg: SalesSegment, today = todayIso()): boolean {
  if (r.kind !== 'invoice' || r.status.key !== seg) return false;
  return seg !== 'paid' || r.date >= addDays(today, -30);
}
