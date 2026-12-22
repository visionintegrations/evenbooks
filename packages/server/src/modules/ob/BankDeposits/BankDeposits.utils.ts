/**
 * Evenbooks A5: pure rules for bank deposits and customer credits.
 * Money is handled in integer milli-units (the GL column scale, DECIMAL(13,3)) to avoid float drift.
 * See docs/evenbooks/design/a5-undeposited-funds.md.
 */
import { HttpStatus } from '@nestjs/common';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import { Ledger } from '@/modules/Ledger/Ledger';
import { centsToNumber, homeCents } from '@/modules/ob/Fx/fx-money';
import { depositLineHome } from './BankDeposits.fx';

export const BANK_DEPOSIT_REFERENCE = 'BankDeposit';
export const VOID_NOTE = 'Voided';

export enum BankDepositError {
  BANK_DEPOSIT_NOT_FOUND = 'BANK_DEPOSIT_NOT_FOUND',
  BANK_DEPOSIT_ALREADY_VOIDED = 'BANK_DEPOSIT_ALREADY_VOIDED',
  BANK_DEPOSIT_RECONCILED = 'BANK_DEPOSIT_RECONCILED',
  BANK_DEPOSIT_MATCHED = 'BANK_DEPOSIT_MATCHED',
  DEPOSIT_EMPTY = 'DEPOSIT_EMPTY',
  DEPOSIT_TOTAL_NOT_POSITIVE = 'DEPOSIT_TOTAL_NOT_POSITIVE',
  DEPOSIT_ACCOUNT_INVALID = 'DEPOSIT_ACCOUNT_INVALID',
  DEPOSIT_ACCOUNT_CURRENCY_UNSUPPORTED = 'DEPOSIT_ACCOUNT_CURRENCY_UNSUPPORTED',
  DEPOSIT_LINE_ACCOUNT_INVALID = 'DEPOSIT_LINE_ACCOUNT_INVALID',
  DEPOSIT_LINE_AMOUNT_INVALID = 'DEPOSIT_LINE_AMOUNT_INVALID',
  DEPOSIT_LINE_CONTACT_INVALID = 'DEPOSIT_LINE_CONTACT_INVALID',
  DEPOSIT_LEDGER_UNBALANCED = 'DEPOSIT_LEDGER_UNBALANCED',
  DEPOSIT_LEDGER_ROWS_MISSING = 'DEPOSIT_LEDGER_ROWS_MISSING',
  CASH_BACK_INVALID = 'CASH_BACK_INVALID',
  UNDEPOSITED_ITEM_NOT_FOUND = 'UNDEPOSITED_ITEM_NOT_FOUND',
  UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS = 'UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS',
  UNDEPOSITED_ITEM_ALREADY_DEPOSITED = 'UNDEPOSITED_ITEM_ALREADY_DEPOSITED',
  UNDEPOSITED_ITEM_DUPLICATE = 'UNDEPOSITED_ITEM_DUPLICATE',
  TRANSACTION_DEPOSITED = 'TRANSACTION_DEPOSITED',
  PAYMENT_AMOUNT_REQUIRED = 'PAYMENT_AMOUNT_REQUIRED',
  PAYMENT_AMOUNT_LESS_THAN_APPLIED = 'PAYMENT_AMOUNT_LESS_THAN_APPLIED',
  CUSTOMER_CREDIT_NOT_FOUND = 'CUSTOMER_CREDIT_NOT_FOUND',
  CREDIT_EXCEEDS_UNAPPLIED = 'CREDIT_EXCEEDS_UNAPPLIED',
  CREDIT_AMOUNT_INVALID = 'CREDIT_AMOUNT_INVALID',
  CREDIT_EXCEEDS_INVOICE_DUE = 'CREDIT_EXCEEDS_INVOICE_DUE',
  DEPOSIT_DATE_BEFORE_ITEM = 'DEPOSIT_DATE_BEFORE_ITEM',
}

const MESSAGES: Record<BankDepositError, string> = {
  BANK_DEPOSIT_NOT_FOUND: 'The bank deposit was not found.',
  BANK_DEPOSIT_ALREADY_VOIDED: 'The bank deposit is already voided.',
  BANK_DEPOSIT_MATCHED:
    'The bank deposit is matched to a bank transaction. Unmatch it first.',
  BANK_DEPOSIT_RECONCILED:
    'The bank deposit belongs to a completed reconciliation. Undo the reconciliation first.',
  DEPOSIT_EMPTY: 'Select at least one payment or add a line to the deposit.',
  DEPOSIT_TOTAL_NOT_POSITIVE: 'The deposit total must be more than zero.',
  DEPOSIT_ACCOUNT_INVALID:
    'Deposit to must be a bank or cash account other than Undeposited Funds.',
  DEPOSIT_ACCOUNT_CURRENCY_UNSUPPORTED:
    'Bank deposits are supported in the base currency only.',
  DEPOSIT_LINE_ACCOUNT_INVALID:
    'A deposit line account must be an active account other than Undeposited Funds, the deposit account, A/R or A/P.',
  DEPOSIT_LINE_AMOUNT_INVALID: 'A deposit line amount cannot be zero.',
  DEPOSIT_LINE_CONTACT_INVALID:
    'The received-from name on a deposit line was not found.',
  DEPOSIT_LEDGER_UNBALANCED: 'The deposit journal does not balance.',
  DEPOSIT_LEDGER_ROWS_MISSING:
    'The ledger entries of this deposit were not found, so it cannot be voided.',
  CASH_BACK_INVALID:
    'Cash back needs an account and an amount between zero and the deposit subtotal.',
  UNDEPOSITED_ITEM_NOT_FOUND: 'A selected payment was not found.',
  UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS:
    'A selected payment was not received into Undeposited Funds.',
  UNDEPOSITED_ITEM_ALREADY_DEPOSITED:
    'A selected payment is already in another deposit.',
  UNDEPOSITED_ITEM_DUPLICATE: 'A payment is selected more than once.',
  TRANSACTION_DEPOSITED:
    'This transaction is in a bank deposit. Void or delete the deposit first.',
  PAYMENT_AMOUNT_REQUIRED:
    'Enter the amount received when no invoice is selected.',
  PAYMENT_AMOUNT_LESS_THAN_APPLIED:
    'The amount received is less than the amount applied to invoices.',
  CUSTOMER_CREDIT_NOT_FOUND: 'The customer payment was not found.',
  CREDIT_EXCEEDS_UNAPPLIED:
    'The amount to apply is more than the unapplied credit.',
  CREDIT_AMOUNT_INVALID: 'The amount to apply must be more than zero.',
  CREDIT_EXCEEDS_INVOICE_DUE:
    'The amount to apply is more than the invoice balance due.',
  DEPOSIT_DATE_BEFORE_ITEM:
    'The deposit date cannot be before the date of a payment in it.',
};

/** Refusals of the shared bank checks (`assertLedgerRowsUnlocked`). */
export const BANK_DEPOSIT_GUARD_CODES = {
  reconciled: {
    code: BankDepositError.BANK_DEPOSIT_RECONCILED,
    message: MESSAGES.BANK_DEPOSIT_RECONCILED,
  },
  matched: {
    code: BankDepositError.BANK_DEPOSIT_MATCHED,
    message: MESSAGES.BANK_DEPOSIT_MATCHED,
  },
};

export const depositError = (code: BankDepositError, payload?: any) =>
  new ServiceError(
    code,
    MESSAGES[code],
    payload,
    code === BankDepositError.BANK_DEPOSIT_NOT_FOUND
      ? HttpStatus.NOT_FOUND
      : HttpStatus.BAD_REQUEST,
  );

export const toMilli = (v: unknown): number =>
  Math.round(Number(v || 0) * 1000);
export const fromMilli = (m: number): number => m / 1000;

export interface DepositTotalsInput {
  items: Array<{ amount: number | string }>;
  lines: Array<{ amount: number | string }>;
  cashBackAmount?: number | string | null;
}

/** Total = selected items + added lines − cash back. Validates amounts. */
export function computeDepositTotals(input: DepositTotalsInput) {
  const { items, lines } = input;
  if (items.length === 0 && lines.length === 0) {
    throw depositError(BankDepositError.DEPOSIT_EMPTY);
  }
  if (lines.some((l) => toMilli(l.amount) === 0)) {
    throw depositError(BankDepositError.DEPOSIT_LINE_AMOUNT_INVALID);
  }
  const subtotal = [...items, ...lines].reduce(
    (a, r) => a + toMilli(r.amount),
    0,
  );
  const cashBack = toMilli(input.cashBackAmount);
  if (cashBack < 0 || cashBack > Math.max(subtotal, 0)) {
    throw depositError(BankDepositError.CASH_BACK_INVALID);
  }
  const total = subtotal - cashBack;
  if (total <= 0) {
    throw depositError(BankDepositError.DEPOSIT_TOTAL_NOT_POSITIVE);
  }
  return { subtotal: fromMilli(subtotal), total: fromMilli(total) };
}

export interface DepositHeader {
  id: number;
  depositAccountId: number;
  depositDate: any;
  referenceNo?: string | null;
  currencyCode: string;
  total: number | string;
  cashBackAccountId?: number | null;
  cashBackAmount?: number | string | null;
  userId?: number | null;
  branchId?: number | null;
  /** M8-FX: deposit rate (home per deposit-currency unit). */
  exchangeRate?: number | string | null;
  /**
   * M8-FX: the deposit account is in a foreign currency (set by the service
   * from the currencies, never from the rate: a foreign rate can be 1).
   */
  foreign?: boolean;
}

export interface DepositLineRow {
  index: number;
  type: 'payment_received' | 'sale_receipt' | 'other';
  accountId: number;
  amount: number | string;
  description?: string | null;
  receivedFromId?: number | null;
  /** M8-FX: home value of a selected item in a foreign deposit (what it holds in UF). */
  homeAmount?: number | string | null;
}

/**
 * The deposit journal: Dr deposit account (total), Dr cash-back account, Cr each line's
 * account (Undeposited Funds for payments/receipts) on its received-from contact. A negative
 * line posts as a debit.
 * Rows are general basis (both cash and accrual reports).
 */
export function buildBankDepositEntries(
  deposit: DepositHeader,
  lines: DepositLineRow[],
  accountNormals: Record<number, string>,
): ILedgerEntry[] {
  if (deposit.foreign) {
    return buildForeignDepositEntries(deposit, lines, accountNormals);
  }
  const common = {
    currencyCode: deposit.currencyCode,
    exchangeRate: 1,
    date: deposit.depositDate,
    transactionType: BANK_DEPOSIT_REFERENCE,
    transactionId: deposit.id,
    transactionNumber: deposit.referenceNo || undefined,
    referenceNumber: deposit.referenceNo || undefined,
    userId: deposit.userId ?? undefined,
    branchId: deposit.branchId ?? undefined,
  };
  const normal = (id: number) => accountNormals[id] || 'debit';
  const entries: ILedgerEntry[] = [
    {
      ...common,
      debit: fromMilli(toMilli(deposit.total)),
      credit: 0,
      accountId: deposit.depositAccountId,
      accountNormal: normal(deposit.depositAccountId),
      index: 1,
    } as ILedgerEntry,
  ];
  const cashBack = toMilli(deposit.cashBackAmount);
  if (cashBack > 0 && deposit.cashBackAccountId) {
    entries.push({
      ...common,
      debit: fromMilli(cashBack),
      credit: 0,
      accountId: deposit.cashBackAccountId,
      accountNormal: normal(deposit.cashBackAccountId),
      note: 'Cash back',
      index: 2,
    } as ILedgerEntry);
  }
  lines.forEach((line, i) => {
    const m = toMilli(line.amount);
    if (m === 0) return;
    entries.push({
      ...common,
      debit: m < 0 ? fromMilli(-m) : 0,
      credit: m > 0 ? fromMilli(m) : 0,
      accountId: line.accountId,
      accountNormal: normal(line.accountId),
      // Evenbooks C3: the received-from customer, so reports split a deposit per customer.
      contactId: line.receivedFromId ?? undefined,
      note: line.description || undefined,
      index: i + 3,
    } as ILedgerEntry);
  });
  if (!isBalanced(entries)) {
    throw depositError(BankDepositError.DEPOSIT_LEDGER_UNBALANCED);
  }
  return entries;
}

/**
 * M8-FX slice 3: a deposit into a foreign account. Amounts are in the
 * deposit currency; every row carries home values in exact cents: selected
 * items at their own home value (`homeAmount`), added lines and cash back at
 * the deposit rate, and the deposit account takes the balancing sum.
 */
function buildForeignDepositEntries(
  deposit: DepositHeader,
  lines: DepositLineRow[],
  accountNormals: Record<number, string>,
): ILedgerEntry[] {
  const rate = Number(deposit.exchangeRate);
  const common = {
    currencyCode: deposit.currencyCode,
    exchangeRate: rate,
    date: deposit.depositDate,
    transactionType: BANK_DEPOSIT_REFERENCE,
    transactionId: deposit.id,
    transactionNumber: deposit.referenceNo || undefined,
    referenceNumber: deposit.referenceNo || undefined,
    userId: deposit.userId ?? undefined,
    branchId: deposit.branchId ?? undefined,
  };
  const normal = (id: number) => accountNormals[id] || 'debit';
  const lineRows: ILedgerEntry[] = [];
  let credits = 0n;
  lines.forEach((line, i) => {
    if (toMilli(line.amount) === 0) return;
    const home = depositLineHome(line, rate);
    credits += home;
    lineRows.push({
      ...common,
      debit: home < 0n ? centsToNumber(-home) : 0,
      credit: home > 0n ? centsToNumber(home) : 0,
      accountId: line.accountId,
      accountNormal: normal(line.accountId),
      contactId: line.receivedFromId ?? undefined,
      note: line.description || undefined,
      index: i + 3,
    } as ILedgerEntry);
  });
  const cashBackHome =
    toMilli(deposit.cashBackAmount) > 0 && deposit.cashBackAccountId
      ? homeCents(deposit.cashBackAmount, rate)
      : 0n;
  const bankHome = credits - cashBackHome;
  if (bankHome <= 0n) {
    throw depositError(BankDepositError.DEPOSIT_TOTAL_NOT_POSITIVE);
  }
  const entries: ILedgerEntry[] = [
    {
      ...common,
      debit: centsToNumber(bankHome),
      credit: 0,
      accountId: deposit.depositAccountId,
      accountNormal: normal(deposit.depositAccountId),
      index: 1,
    } as ILedgerEntry,
  ];
  if (cashBackHome > 0n) {
    entries.push({
      ...common,
      debit: centsToNumber(cashBackHome),
      credit: 0,
      accountId: deposit.cashBackAccountId!,
      accountNormal: normal(deposit.cashBackAccountId!),
      note: 'Cash back',
      index: 2,
    } as ILedgerEntry);
  }
  entries.push(...lineRows);
  if (!isBalanced(entries)) {
    throw depositError(BankDepositError.DEPOSIT_LEDGER_UNBALANCED);
  }
  return entries;
}

/** Reversing rows for a void: same reference and date, sides swapped, note `Voided`. */
export function reverseEntries(entries: ILedgerEntry[]): ILedgerEntry[] {
  return entries.map((e) => ({
    ...e,
    debit: e.credit,
    credit: e.debit,
    note: VOID_NOTE,
  }));
}

/**
 * Every received-from contact on the deposit lines must exist: the id reaches the ledger,
 * and the contact-balance writer reads the contact (an unknown id was a 500).
 */
export function validateLineContacts(
  receivedFromIds: Array<number | null | undefined>,
  knownContactIds: number[],
): void {
  const known = new Set(knownContactIds.map(Number));
  const bad = receivedFromIds.find(
    (id) => id != null && !known.has(Number(id)),
  );
  if (bad != null) {
    throw depositError(BankDepositError.DEPOSIT_LINE_CONTACT_INVALID, {
      receivedFromId: bad,
    });
  }
}

/** A stored GL row of the deposit, with its account (for the account normal). */
export type StoredDepositRow = Parameters<typeof Ledger.mapTransaction>[0];

/**
 * Void rows built from the deposit's STORED ledger rows: sides swapped, everything else
 * (contact included) kept, so the void nets each account and contact to zero even for
 * deposits posted before their lines carried a contact.
 */
export function reverseStoredRows(rows: StoredDepositRow[]): ILedgerEntry[] {
  return reverseEntries(
    rows.map((row) => ({
      ...Ledger.mapTransaction(row),
      entryId: undefined,
      userId: (row as any).userId ?? undefined,
    })),
  );
}

export function isBalanced(
  entries: Array<{ debit: unknown; credit: unknown }>,
): boolean {
  const d = entries.reduce((a, e) => a + toMilli(e.debit), 0);
  const c = entries.reduce((a, e) => a + toMilli(e.credit), 0);
  return d === c;
}

/** Unapplied part of a payment received (amount − applied to invoices), milli-units. */
export function unappliedMilli(payment: {
  amount: number | string;
  entries?: Array<{ paymentAmount: number | string; invoiceId?: number }>;
}): number {
  const applied = (payment.entries || []).reduce(
    (a, e) => a + toMilli(e.paymentAmount),
    0,
  );
  return toMilli(payment.amount) - applied;
}

export interface PaymentEntryLike {
  id?: number;
  invoiceId: number;
  paymentAmount: number | string;
  index?: number;
}

/**
 * Adds credit applications to a payment's invoice lines (increasing a line that already
 * pays the same invoice). The applied total must stay within the payment amount.
 */
export function mergeCreditEntries(
  existing: PaymentEntryLike[],
  applications: Array<{ invoiceId: number; amount: number | string }>,
  paymentAmount: number | string,
  invoiceDue?: Record<number, number | string>,
): PaymentEntryLike[] {
  if (
    applications.length === 0 ||
    applications.some((a) => toMilli(a.amount) <= 0)
  ) {
    throw depositError(BankDepositError.CREDIT_AMOUNT_INVALID);
  }
  const unapplied = unappliedMilli({
    amount: paymentAmount,
    entries: existing,
  });
  const applying = applications.reduce((a, x) => a + toMilli(x.amount), 0);
  if (applying > unapplied) {
    throw depositError(BankDepositError.CREDIT_EXCEEDS_UNAPPLIED, {
      unapplied: fromMilli(unapplied),
    });
  }
  if (invoiceDue) {
    const perInvoice = new Map<number, number>();
    applications.forEach((a) =>
      perInvoice.set(
        a.invoiceId,
        (perInvoice.get(a.invoiceId) || 0) + toMilli(a.amount),
      ),
    );
    for (const [invoiceId, amount] of perInvoice) {
      const due = invoiceDue[invoiceId];
      if (due === undefined || amount > toMilli(due)) {
        throw depositError(BankDepositError.CREDIT_EXCEEDS_INVOICE_DUE, {
          invoiceId,
          dueAmount: due === undefined ? null : fromMilli(toMilli(due)),
        });
      }
    }
  }
  const merged = existing.map((e) => ({
    ...e,
    paymentAmount: toMilli(e.paymentAmount),
  }));
  let nextIndex = merged.reduce((a, e) => Math.max(a, e.index || 0), 0);
  for (const app of applications) {
    const line = merged.find((e) => e.invoiceId === app.invoiceId);
    if (line) {
      line.paymentAmount += toMilli(app.amount);
    } else {
      nextIndex += 1;
      merged.push({
        invoiceId: app.invoiceId,
        paymentAmount: toMilli(app.amount),
        index: nextIndex,
      });
    }
  }
  return merged.map((e) => ({
    ...e,
    paymentAmount: fromMilli(e.paymentAmount),
  }));
}

export const sourceKey = (type: string, id: number) => `${type}:${id}`;

/**
 * Payment received amount rules: with no invoice lines the amount received is required
 * (the whole payment is customer credit); the amount can never be below the applied total.
 */
export function validatePaymentReceivedAmounts(dto: {
  amount?: number | string | null;
  entries?: Array<{ paymentAmount: number | string }>;
}) {
  const entries = dto.entries || [];
  const hasAmount = dto.amount !== undefined && dto.amount !== null;
  if (entries.length === 0 && (!hasAmount || toMilli(dto.amount) <= 0)) {
    throw depositError(BankDepositError.PAYMENT_AMOUNT_REQUIRED);
  }
  if (hasAmount && unappliedMilli({ amount: dto.amount!, entries }) < 0) {
    throw depositError(BankDepositError.PAYMENT_AMOUNT_LESS_THAN_APPLIED);
  }
}

/**
 * Whether an edit of a deposited payment/receipt keeps it exactly as deposited:
 * still in Undeposited Funds, for the same base-currency amount.
 */
export function depositedItemUnchanged(
  line: { accountId: number; amount: number | string },
  doc: { depositAccountId: number; localAmount: number | string; date?: any },
  depositDate?: any,
) {
  return (
    doc.depositAccountId === line.accountId &&
    toMilli(doc.localAmount) === toMilli(line.amount) &&
    !isAfterDay(doc.date, depositDate)
  );
}

/** True when day `a` is after day `b` (YYYY-MM-DD compare); false if either is missing. */
export function isAfterDay(a: any, b: any): boolean {
  if (!a || !b) return false;
  return ymd(a) > ymd(b);
}

export const ymd = (d: any): string =>
  d instanceof Date ? moment(d).format('YYYY-MM-DD') : String(d).slice(0, 10);
