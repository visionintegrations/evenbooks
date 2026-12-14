/**
 * Evenbooks B3: pure builders for customer statements (balance forward, open item,
 * transaction). Amounts are base currency, handled in integer milli-units.
 * See docs/evenbooks/design/b3-delayed-charges-statements.md.
 */
import { HttpStatus } from '@nestjs/common';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';

export type StatementType = 'balance_forward' | 'open_item' | 'transaction';
export const STATEMENT_TYPES: StatementType[] = [
  'balance_forward',
  'open_item',
  'transaction',
];

export enum StatementError {
  STATEMENT_NOT_FOUND = 'STATEMENT_NOT_FOUND',
  STATEMENT_DATE_RANGE_INVALID = 'STATEMENT_DATE_RANGE_INVALID',
  CUSTOMER_NOT_FOUND = 'CUSTOMER_NOT_FOUND',
  STATEMENT_NO_CUSTOMERS = 'STATEMENT_NO_CUSTOMERS',
}

const MESSAGES: Record<StatementError, string> = {
  STATEMENT_NOT_FOUND: 'The statement was not found.',
  STATEMENT_DATE_RANGE_INVALID:
    'Balance forward and transaction statements need a start date on or before the end date.',
  CUSTOMER_NOT_FOUND: 'The customer was not found.',
  STATEMENT_NO_CUSTOMERS: 'No customers match the statement filter.',
};

export function statementError(type: StatementError, payload?: unknown) {
  const status =
    type === StatementError.STATEMENT_NOT_FOUND ||
    type === StatementError.CUSTOMER_NOT_FOUND
      ? HttpStatus.NOT_FOUND
      : HttpStatus.BAD_REQUEST;
  return new ServiceError(type, MESSAGES[type], payload, status);
}

export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);
export const fromMilli = (m: number): number => m / 1000;
const ymd = (d: moment.MomentInput) => moment(d).format('YYYY-MM-DD');

export interface StatementParams {
  statementType: StatementType;
  statementDate: string;
  startDate: string | null;
  endDate: string;
}

/**
 * Normalises the statement parameters. Open item uses the statement date only; the other
 * types need start ≤ end (end defaults to the statement date, start to the 1st of its month).
 */
export function resolveStatementParams(input: {
  statementType?: string;
  statementDate?: string;
  startDate?: string;
  endDate?: string;
}): StatementParams {
  const statementType = (input.statementType ||
    'balance_forward') as StatementType;
  const statementDate = ymd(input.statementDate || moment());
  if (statementType === 'open_item') {
    return {
      statementType,
      statementDate,
      startDate: null,
      endDate: statementDate,
    };
  }
  const endDate = ymd(input.endDate || statementDate);
  const startDate = ymd(
    input.startDate || moment(endDate).startOf('month').toDate(),
  );
  if (startDate > endDate) {
    throw statementError(StatementError.STATEMENT_DATE_RANGE_INVALID);
  }
  return { statementType, statementDate, startDate, endDate };
}

export interface LedgerRowLike {
  id?: number;
  date: string | Date;
  referenceType: string;
  referenceId: number;
  transactionNumber?: string | null;
  referenceNumber?: string | null;
  debit: number | string | null;
  credit: number | string | null;
}

const TYPE_LABELS: Record<string, string> = {
  SaleInvoice: 'Invoice',
  PaymentReceive: 'Payment',
  CreditNote: 'Credit memo',
  RefundCreditNote: 'Refund',
  ManualJournal: 'Journal entry',
  SaleReceipt: 'Sales receipt',
  InvoiceWriteOff: 'Write-off',
  BankDeposit: 'Deposit',
  RefundReceipt: 'Refund receipt',
};

export const typeLabel = (referenceType: string) =>
  TYPE_LABELS[referenceType] || referenceType;

export interface ActivityLine {
  date: string;
  referenceType: string;
  referenceId: number;
  type: string;
  number: string | null;
  amount: number;
  charge: number;
  credit: number;
  balance: number;
}

/** The document a ledger row is shown under, when it is not the row's own reference (P4 D2). */
export interface ActivityOwner {
  referenceType: string;
  referenceId: number;
  number: string | null;
}

/**
 * A live refund receipt's two halves (its credit note and the credit note's refund), keyed
 * `CreditNote:<id>` / `RefundCreditNote:<id>`, so the statement shows them as one line.
 */
export function refundReceiptOwners(
  receipts: {
    id: number;
    creditNoteId: number;
    refundCreditNoteId: number;
    number?: string | null;
  }[],
): Map<string, ActivityOwner> {
  const owners = new Map<string, ActivityOwner>();
  for (const r of receipts) {
    const owner = {
      referenceType: 'RefundReceipt',
      referenceId: r.id,
      number: r.number ?? null,
    };
    owners.set(`CreditNote:${r.creditNoteId}`, owner);
    owners.set(`RefundCreditNote:${r.refundCreditNoteId}`, owner);
  }
  return owners;
}

/**
 * Groups A/R ledger rows (already limited to `date ≤ end`) into one line per source
 * transaction within [start, end], with a running balance from the opening balance.
 * `owners` regroups rows under another document (a refund receipt's two halves become one
 * line that keeps its gross charge and credit even though it nets to zero).
 */
export function buildActivity(
  rows: LedgerRowLike[],
  startDate: string,
  owners: Map<string, ActivityOwner> = new Map(),
) {
  let opening = 0;
  const groups = new Map<
    string,
    {
      line: Omit<ActivityLine, 'balance'>;
      firstId: number;
      milli: number;
      debits: number;
      credits: number;
      owned: boolean;
    }
  >();
  for (const r of rows) {
    const signed = toMilli(r.debit) - toMilli(r.credit);
    const date = ymd(r.date);
    if (date < startDate) {
      opening += signed;
      continue;
    }
    const owner = owners.get(`${r.referenceType}:${r.referenceId}`);
    const referenceType = owner?.referenceType ?? r.referenceType;
    const referenceId = owner?.referenceId ?? r.referenceId;
    const key = `${referenceType}:${referenceId}:${date}`;
    const g = groups.get(key);
    const debit = toMilli(r.debit);
    const credit = toMilli(r.credit);
    if (g) {
      g.milli += signed;
      g.debits += debit;
      g.credits += credit;
      g.firstId = Math.min(g.firstId, r.id ?? 0);
    } else {
      groups.set(key, {
        line: {
          date,
          referenceType,
          referenceId,
          type: typeLabel(referenceType),
          number: owner
            ? owner.number
            : r.transactionNumber || r.referenceNumber || null,
          amount: 0,
          charge: 0,
          credit: 0,
        },
        firstId: r.id ?? 0,
        milli: signed,
        debits: debit,
        credits: credit,
        owned: Boolean(owner),
      });
    }
  }
  const sorted = [...groups.values()]
    .filter((g) => g.milli !== 0 || (g.owned && g.debits !== 0))
    .sort((a, b) =>
      a.line.date === b.line.date
        ? a.firstId - b.firstId
        : a.line.date < b.line.date
          ? -1
          : 1,
    );
  let running = opening;
  let charges = 0;
  let credits = 0;
  const lines: ActivityLine[] = sorted.map((g) => {
    running += g.milli;
    // A regrouped document shows its gross charge and credit (a refund receipt: both its total).
    const charge = g.owned ? g.debits : Math.max(g.milli, 0);
    const credit = g.owned ? g.credits : Math.max(-g.milli, 0);
    charges += charge;
    credits += credit;
    return {
      ...g.line,
      amount: fromMilli(g.milli),
      charge: charge ? fromMilli(charge) : 0,
      credit: credit ? fromMilli(credit) : 0,
      balance: fromMilli(running),
    };
  });
  return {
    openingBalance: fromMilli(opening),
    lines,
    totalCharges: fromMilli(charges),
    totalCredits: fromMilli(credits),
    endingBalance: fromMilli(running),
  };
}

export interface OpenInvoiceLike {
  id: number;
  invoiceNo?: string | null;
  invoiceDate: string | Date;
  dueDate: string | Date;
  totalLocal: number;
  dueAmountLocal: number;
}

export interface OpenCreditLike {
  id: number;
  kind: 'payment' | 'credit_note';
  number?: string | null;
  date: string | Date;
  originalLocal: number;
  openLocal: number;
}

export interface AgingBuckets {
  current: number;
  days1To30: number;
  days31To60: number;
  days61To90: number;
  days91Plus: number;
  unappliedCredits: number;
  total: number;
}

/** Days-past-due buckets of the open invoices as of `asOf`, minus unapplied credits. */
export function agingBuckets(
  invoices: OpenInvoiceLike[],
  credits: OpenCreditLike[],
  asOf: string,
): AgingBuckets {
  const b = { c: 0, b1: 0, b2: 0, b3: 0, b4: 0 };
  for (const inv of invoices) {
    const due = toMilli(inv.dueAmountLocal);
    const days = moment(asOf).diff(moment(ymd(inv.dueDate)), 'days');
    if (days <= 0) b.c += due;
    else if (days <= 30) b.b1 += due;
    else if (days <= 60) b.b2 += due;
    else if (days <= 90) b.b3 += due;
    else b.b4 += due;
  }
  const cr = credits.reduce((a, c) => a + toMilli(c.openLocal), 0);
  return {
    current: fromMilli(b.c),
    days1To30: fromMilli(b.b1),
    days31To60: fromMilli(b.b2),
    days61To90: fromMilli(b.b3),
    days91Plus: fromMilli(b.b4),
    unappliedCredits: fromMilli(-cr),
    total: fromMilli(b.c + b.b1 + b.b2 + b.b3 + b.b4 - cr),
  };
}

export interface OpenItemLine {
  date: string;
  type: string;
  referenceType: string;
  referenceId: number;
  number: string | null;
  dueDate: string | null;
  originalAmount: number;
  openBalance: number;
}

/** Open invoices (positive) and open credits (negative), oldest first. */
export function buildOpenItems(
  invoices: OpenInvoiceLike[],
  credits: OpenCreditLike[],
) {
  const lines: OpenItemLine[] = [
    ...invoices.map((inv) => ({
      date: ymd(inv.invoiceDate),
      type: 'Invoice',
      referenceType: 'SaleInvoice',
      referenceId: inv.id,
      number: inv.invoiceNo || null,
      dueDate: ymd(inv.dueDate),
      originalAmount: fromMilli(toMilli(inv.totalLocal)),
      openBalance: fromMilli(toMilli(inv.dueAmountLocal)),
    })),
    ...credits.map((c) => ({
      date: ymd(c.date),
      type: c.kind === 'payment' ? 'Payment' : 'Credit memo',
      referenceType: c.kind === 'payment' ? 'PaymentReceive' : 'CreditNote',
      referenceId: c.id,
      number: c.number || null,
      dueDate: null,
      originalAmount: fromMilli(-toMilli(c.originalLocal)),
      openBalance: fromMilli(-toMilli(c.openLocal)),
    })),
  ].sort((a, b) =>
    a.date === b.date
      ? a.referenceId - b.referenceId
      : a.date < b.date
        ? -1
        : 1,
  );
  const total = lines.reduce((a, l) => a + toMilli(l.openBalance), 0);
  return { lines, total: fromMilli(total) };
}

/** Recipients filter: Open = balance > 0; Overdue = has an overdue open invoice. */
export function matchesBalanceStatus(
  status: 'all' | 'open' | 'overdue' | undefined,
  balance: number,
  overdue: boolean,
) {
  if (status === 'open') return toMilli(balance) > 0;
  if (status === 'overdue') return overdue && toMilli(balance) > 0;
  return true;
}
