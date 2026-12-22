/**
 * Evenbooks B1: pure rules for customer deposits (retainers) held as a liability.
 * Money is handled in integer milli-units (DECIMAL(13,3)), never floats.
 * See docs/evenbooks/design/b1-deposits-retainers.md.
 */
import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import type { ILedgerEntry } from '@/modules/Ledger/types/Ledger.types';
import {
  fromMilli,
  isAfterDay,
  isBalanced,
  toMilli,
  ymd,
} from '../BankDeposits/BankDeposits.utils';

export const CUSTOMER_DEPOSIT_REFERENCE = 'CustomerDeposit';
export const CUSTOMER_DEPOSIT_APPLICATION_REFERENCE =
  'CustomerDepositApplication';
export const CUSTOMER_DEPOSIT_REFUND_REFERENCE = 'CustomerDepositRefund';
export const CUSTOMER_DEPOSITS_SLUG = 'customer-deposits';
/** A5 undeposited item type for retainers received into Undeposited Funds. */
export const CUSTOMER_DEPOSIT_ITEM_TYPE = 'customer_deposit';

export enum CustomerDepositError {
  CUSTOMER_DEPOSIT_NOT_FOUND = 'CUSTOMER_DEPOSIT_NOT_FOUND',
  CUSTOMER_DEPOSIT_ALLOCATION_NOT_FOUND = 'CUSTOMER_DEPOSIT_ALLOCATION_NOT_FOUND',
  CUSTOMER_DEPOSIT_CUSTOMER_INVALID = 'CUSTOMER_DEPOSIT_CUSTOMER_INVALID',
  CUSTOMER_DEPOSIT_AMOUNT_INVALID = 'CUSTOMER_DEPOSIT_AMOUNT_INVALID',
  CUSTOMER_DEPOSIT_ACCOUNT_INVALID = 'CUSTOMER_DEPOSIT_ACCOUNT_INVALID',
  CUSTOMER_DEPOSIT_LIABILITY_ACCOUNT_INVALID = 'CUSTOMER_DEPOSIT_LIABILITY_ACCOUNT_INVALID',
  CUSTOMER_DEPOSIT_CURRENCY_UNSUPPORTED = 'CUSTOMER_DEPOSIT_CURRENCY_UNSUPPORTED',
  CUSTOMER_DEPOSIT_EXCEEDS_REMAINING = 'CUSTOMER_DEPOSIT_EXCEEDS_REMAINING',
  CUSTOMER_DEPOSIT_INVOICE_INVALID = 'CUSTOMER_DEPOSIT_INVOICE_INVALID',
  CUSTOMER_DEPOSIT_EXCEEDS_INVOICE_DUE = 'CUSTOMER_DEPOSIT_EXCEEDS_INVOICE_DUE',
  CUSTOMER_DEPOSIT_DATE_INVALID = 'CUSTOMER_DEPOSIT_DATE_INVALID',
  CUSTOMER_DEPOSIT_REFUND_ACCOUNT_INVALID = 'CUSTOMER_DEPOSIT_REFUND_ACCOUNT_INVALID',
  CUSTOMER_DEPOSIT_ALREADY_VOIDED = 'CUSTOMER_DEPOSIT_ALREADY_VOIDED',
  CUSTOMER_DEPOSIT_RECONCILED = 'CUSTOMER_DEPOSIT_RECONCILED',
  CUSTOMER_DEPOSIT_ALLOCATION_ALREADY_VOIDED = 'CUSTOMER_DEPOSIT_ALLOCATION_ALREADY_VOIDED',
  CUSTOMER_DEPOSIT_HAS_ALLOCATIONS = 'CUSTOMER_DEPOSIT_HAS_ALLOCATIONS',
  CUSTOMER_DEPOSIT_LEDGER_UNBALANCED = 'CUSTOMER_DEPOSIT_LEDGER_UNBALANCED',
  INVOICE_HAS_CUSTOMER_DEPOSITS = 'INVOICE_HAS_CUSTOMER_DEPOSITS',
  CUSTOMER_DEPOSIT_BUSY = 'CUSTOMER_DEPOSIT_BUSY',
}

const MESSAGES: Record<CustomerDepositError, string> = {
  CUSTOMER_DEPOSIT_NOT_FOUND: 'The customer deposit was not found.',
  CUSTOMER_DEPOSIT_ALLOCATION_NOT_FOUND:
    'The deposit application or refund was not found.',
  CUSTOMER_DEPOSIT_CUSTOMER_INVALID: 'Choose an existing customer.',
  CUSTOMER_DEPOSIT_AMOUNT_INVALID:
    'The amount must be more than zero, with at most three decimals.',
  CUSTOMER_DEPOSIT_ACCOUNT_INVALID:
    'Deposit to must be an active bank, cash or Undeposited Funds account.',
  CUSTOMER_DEPOSIT_LIABILITY_ACCOUNT_INVALID:
    'The deposit account must be an active Other Current Liability account.',
  CUSTOMER_DEPOSIT_CURRENCY_UNSUPPORTED:
    'Customer deposits are supported in the base currency only.',
  CUSTOMER_DEPOSIT_EXCEEDS_REMAINING:
    'The amount is more than the unused part of the deposit.',
  CUSTOMER_DEPOSIT_INVOICE_INVALID:
    "The invoice must be a sent (not draft) invoice of the deposit's customer in the base currency.",
  CUSTOMER_DEPOSIT_EXCEEDS_INVOICE_DUE:
    'The amount is more than the invoice balance due.',
  CUSTOMER_DEPOSIT_DATE_INVALID:
    'The date cannot be before the deposit date or the invoice date.',
  CUSTOMER_DEPOSIT_REFUND_ACCOUNT_INVALID:
    'Refund from must be an active bank or cash account other than Undeposited Funds.',
  CUSTOMER_DEPOSIT_ALREADY_VOIDED: 'The customer deposit is already voided.',
  CUSTOMER_DEPOSIT_RECONCILED:
    'The customer deposit belongs to a completed reconciliation. Undo the reconciliation first.',
  CUSTOMER_DEPOSIT_ALLOCATION_ALREADY_VOIDED:
    'The deposit application or refund is already voided.',
  CUSTOMER_DEPOSIT_HAS_ALLOCATIONS:
    'Void the applications and refunds of this deposit first.',
  CUSTOMER_DEPOSIT_LEDGER_UNBALANCED: 'The deposit journal does not balance.',
  INVOICE_HAS_CUSTOMER_DEPOSITS:
    'A customer deposit is applied to this invoice. Void the application first.',
  CUSTOMER_DEPOSIT_BUSY:
    'Another customer deposit is being set up right now. Try again in a moment.',
};

const NOT_FOUND = new Set<CustomerDepositError>([
  CustomerDepositError.CUSTOMER_DEPOSIT_NOT_FOUND,
  CustomerDepositError.CUSTOMER_DEPOSIT_ALLOCATION_NOT_FOUND,
]);

export const customerDepositError = (
  code: CustomerDepositError,
  payload?: any,
) =>
  new ServiceError(
    code,
    MESSAGES[code],
    payload,
    NOT_FOUND.has(code)
      ? HttpStatus.NOT_FOUND
      : code === CustomerDepositError.CUSTOMER_DEPOSIT_BUSY
        ? HttpStatus.CONFLICT
        : HttpStatus.BAD_REQUEST,
  );

export type AllocationType = 'invoice' | 'refund';
export type CustomerDepositStatus =
  | 'open'
  | 'partially_applied'
  | 'closed'
  | 'voided';

export interface DepositLike {
  id: number;
  customerId: number;
  depositDate: any;
  depositAccountId: number;
  liabilityAccountId: number;
  amount: number | string;
  currencyCode: string;
  referenceNo?: string | null;
  userId?: number | null;
  branchId?: number | null;
  voidedAt?: any;
}

export interface AllocationLike {
  id: number;
  type: AllocationType;
  invoiceId?: number | null;
  accountId?: number | null;
  date: any;
  amount: number | string;
}

/** The largest value a DECIMAL(13,3) column holds. */
export const MAX_DEPOSIT_AMOUNT = 9_999_999_999.999;

/** Amount > 0, at most 3 decimals (the column scale) and within DECIMAL(13,3). */
export function validateDepositAmount(amount: unknown): number {
  const n = Number(amount);
  if (
    !Number.isFinite(n) ||
    n <= 0 ||
    n > MAX_DEPOSIT_AMOUNT ||
    Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6
  ) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_AMOUNT_INVALID,
    );
  }
  return toMilli(n);
}

function common(deposit: DepositLike, type: string, id: number, date: any) {
  return {
    currencyCode: deposit.currencyCode,
    exchangeRate: 1,
    date: ymd(date),
    transactionType: type,
    transactionId: id,
    transactionNumber: deposit.referenceNo || undefined,
    referenceNumber: deposit.referenceNo || undefined,
    userId: deposit.userId ?? undefined,
    branchId: deposit.branchId ?? undefined,
  };
}

function balanced(entries: ILedgerEntry[]) {
  if (!isBalanced(entries)) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_LEDGER_UNBALANCED,
    );
  }
  return entries;
}

/** Retainer received: Dr deposit account (bank/cash/UF) / Cr liability (customer as contact). */
export function buildReceiptEntries(
  deposit: DepositLike,
  normals: Record<number, string>,
): ILedgerEntry[] {
  const c = common(
    deposit,
    CUSTOMER_DEPOSIT_REFERENCE,
    deposit.id,
    deposit.depositDate,
  );
  const amount = fromMilli(toMilli(deposit.amount));
  return balanced([
    {
      ...c,
      debit: amount,
      credit: 0,
      accountId: deposit.depositAccountId,
      accountNormal: normals[deposit.depositAccountId] || 'debit',
      contactId: deposit.customerId,
      index: 1,
    } as ILedgerEntry,
    {
      ...c,
      debit: 0,
      credit: amount,
      accountId: deposit.liabilityAccountId,
      accountNormal: normals[deposit.liabilityAccountId] || 'credit',
      contactId: deposit.customerId,
      index: 2,
    } as ILedgerEntry,
  ]);
}

/**
 * Application: Dr liability / Cr A/R (customer as contact on both).
 * Refund: Dr liability / Cr the bank or cash account paid from.
 */
export function buildAllocationEntries(
  allocation: AllocationLike,
  deposit: DepositLike,
  arAccountId: number | null,
  normals: Record<number, string>,
): ILedgerEntry[] {
  const isRefund = allocation.type === 'refund';
  const c = common(
    deposit,
    isRefund
      ? CUSTOMER_DEPOSIT_REFUND_REFERENCE
      : CUSTOMER_DEPOSIT_APPLICATION_REFERENCE,
    allocation.id,
    allocation.date,
  );
  const creditAccount = isRefund ? allocation.accountId : arAccountId;
  if (!creditAccount) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_LEDGER_UNBALANCED,
    );
  }
  const amount = fromMilli(toMilli(allocation.amount));
  return balanced([
    {
      ...c,
      debit: amount,
      credit: 0,
      accountId: deposit.liabilityAccountId,
      accountNormal: normals[deposit.liabilityAccountId] || 'credit',
      contactId: deposit.customerId,
      index: 1,
    } as ILedgerEntry,
    {
      ...c,
      debit: 0,
      credit: amount,
      accountId: creditAccount,
      accountNormal: normals[creditAccount] || 'debit',
      contactId: deposit.customerId,
      index: 2,
    } as ILedgerEntry,
  ]);
}

/** Applied, refunded and remaining (live allocations only), and the document status. */
export function summarizeDeposit(
  deposit: { amount: number | string; voidedAt?: any },
  allocations: Array<{ type: AllocationType; amount: any; voidedAt?: any }>,
) {
  const live = allocations.filter((a) => !a.voidedAt);
  const sum = (t: AllocationType) =>
    live.filter((a) => a.type === t).reduce((s, a) => s + toMilli(a.amount), 0);
  const applied = sum('invoice');
  const refunded = sum('refund');
  const remaining = toMilli(deposit.amount) - applied - refunded;
  let status: CustomerDepositStatus;
  if (deposit.voidedAt) status = 'voided';
  else if (remaining <= 0) status = 'closed';
  else if (applied + refunded > 0) status = 'partially_applied';
  else status = 'open';
  return {
    applied: fromMilli(applied),
    refunded: fromMilli(refunded),
    remaining: fromMilli(remaining),
    status,
  };
}

export interface InvoiceLike {
  id: number;
  customerId: number;
  currencyCode: string;
  invoiceDate: any;
  dueAmount: number | string;
  isDelivered: boolean;
}

/**
 * Validates applications of a retainer to invoices. Returns the applied total.
 * `remaining` is the unused retainer in money units, read under the deposit row lock.
 */
export function validateApplications(input: {
  deposit: DepositLike;
  remaining: number | string;
  date: any;
  baseCurrency?: string | null;
  entries: Array<{ invoiceId: number; amount: number | string }>;
  invoices: Record<number, InvoiceLike | undefined>;
}): number {
  const { deposit, entries, invoices } = input;
  if (
    entries.length === 0 ||
    entries.some((e) => toMilli(e.amount) <= 0 || !isMilliExact(e.amount))
  ) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_AMOUNT_INVALID,
    );
  }
  if (isAfterDay(deposit.depositDate, input.date)) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_DATE_INVALID,
      { depositDate: ymd(deposit.depositDate) },
    );
  }
  const perInvoice = new Map<number, number>();
  entries.forEach((e) =>
    perInvoice.set(
      e.invoiceId,
      (perInvoice.get(e.invoiceId) || 0) + toMilli(e.amount),
    ),
  );
  for (const [invoiceId, amount] of perInvoice) {
    const inv = invoices[invoiceId];
    if (
      !inv ||
      inv.customerId !== deposit.customerId ||
      !inv.isDelivered ||
      inv.currencyCode !== deposit.currencyCode ||
      (input.baseCurrency && inv.currencyCode !== input.baseCurrency)
    ) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_INVOICE_INVALID,
        { invoiceId },
      );
    }
    if (isAfterDay(inv.invoiceDate, input.date)) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_DATE_INVALID,
        { invoiceId, invoiceDate: ymd(inv.invoiceDate) },
      );
    }
    if (amount > toMilli(inv.dueAmount)) {
      throw customerDepositError(
        CustomerDepositError.CUSTOMER_DEPOSIT_EXCEEDS_INVOICE_DUE,
        { invoiceId, dueAmount: fromMilli(toMilli(inv.dueAmount)) },
      );
    }
  }
  const total = [...perInvoice.values()].reduce((a, b) => a + b, 0);
  if (total > toMilli(input.remaining)) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_EXCEEDS_REMAINING,
      { remaining: fromMilli(toMilli(input.remaining)) },
    );
  }
  return fromMilli(total);
}

/** Validates a refund of the unused retainer. Returns the refund amount. */
export function validateRefund(input: {
  deposit: DepositLike;
  remaining: number | string;
  amount: number | string;
  date: any;
}): number {
  const amount = validateDepositAmount(input.amount);
  if (isAfterDay(input.deposit.depositDate, input.date)) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_DATE_INVALID,
      { depositDate: ymd(input.deposit.depositDate) },
    );
  }
  if (amount > toMilli(input.remaining)) {
    throw customerDepositError(
      CustomerDepositError.CUSTOMER_DEPOSIT_EXCEEDS_REMAINING,
      { remaining: fromMilli(toMilli(input.remaining)) },
    );
  }
  return fromMilli(amount);
}

const isMilliExact = (v: unknown) => {
  const n = Number(v);
  return Math.abs(n * 1000 - Math.round(n * 1000)) <= 1e-6;
};

/** A default Customer Deposits account is usable only when active and an Other Current Liability. */
export function isUsableLiabilityAccount(
  account: { active?: any; accountType?: string } | null | undefined,
): boolean {
  return (
    !!account &&
    !!account.active &&
    account.accountType === 'other-current-liability'
  );
}

/**
 * Maps each invoice to the A/R account its own GL posted to (first row wins), falling back to
 * `fallbackId` for an invoice with no A/R row.
 */
export function pickInvoiceArAccounts(
  rows: { referenceId: number; accountId: number }[],
  invoiceIds: number[],
  fallbackId: number | null,
): Record<number, number | null> {
  const out: Record<number, number | null> = {};
  for (const r of rows) {
    if (out[r.referenceId] === undefined) out[r.referenceId] = r.accountId;
  }
  for (const id of invoiceIds) {
    if (out[id] === undefined) out[id] = fallbackId;
  }
  return out;
}

/**
 * Runs `fn` while holding a MySQL named lock, so concurrent callers run one after another.
 * `runner.raw` must always run on the same pinned connection (named locks are session-scoped).
 * The lock is always released, as soon as `fn` settles: work that must be visible to the next
 * holder has to be committed by then. If the lock can't be taken in time, throws the retryable
 * CUSTOMER_DEPOSIT_BUSY ServiceError (HTTP 409).
 */
export async function withNamedLock<T>(
  trx: { raw: (sql: string, bindings?: any[]) => Promise<any> },
  name: string,
  fn: () => Promise<T>,
  timeoutSeconds = 10,
): Promise<T> {
  // Named locks are server-wide: scope the name to the tenant database.
  const res = await trx.raw(
    "SELECT GET_LOCK(CONCAT(DATABASE(), ':', ?), ?) AS got",
    [name, timeoutSeconds],
  );
  const got = Number(res?.[0]?.[0]?.got ?? 0);
  if (got !== 1) {
    throw customerDepositError(CustomerDepositError.CUSTOMER_DEPOSIT_BUSY, {
      lock: name,
      retryable: true,
    });
  }
  try {
    return await fn();
  } finally {
    await trx.raw(
      "SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':', ?)) AS released",
      [name],
    );
  }
}

const LOCK_CONFLICT_CODES = new Set([
  'ER_LOCK_DEADLOCK',
  'ER_LOCK_WAIT_TIMEOUT',
]);
const LOCK_CONFLICT_ERRNOS = new Set([1213, 1205]);

/** True for a MySQL deadlock or lock wait timeout, raw (knex) or wrapped by Objection. */
export function isLockConflictError(e: any): boolean {
  return [e, e?.nativeError].some(
    (x) =>
      !!x &&
      (LOCK_CONFLICT_CODES.has(x.code) || LOCK_CONFLICT_ERRNOS.has(x.errno)),
  );
}

const sleepMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs a whole transactional unit of work, re-running it (up to `attempts` times in all, with a
 * small jittered back-off) when MySQL rolls it back as a deadlock or lock wait timeout. A conflict
 * that remains after the last attempt becomes the retryable CUSTOMER_DEPOSIT_BUSY (HTTP 409).
 * `work` must open its own transaction, so each attempt starts clean.
 */
export async function withLockConflictRetry<T>(
  work: () => Promise<T>,
  attempts = 3,
  sleep: (ms: number) => Promise<void> = sleepMs,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (e) {
      if (!isLockConflictError(e)) throw e;
      if (attempt >= attempts) {
        throw customerDepositError(CustomerDepositError.CUSTOMER_DEPOSIT_BUSY, {
          retryable: true,
        });
      }
      await sleep(25 * attempt + Math.floor(Math.random() * 50));
    }
  }
}
