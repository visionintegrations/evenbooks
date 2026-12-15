/**
 * Engine calls for M8 P2 money movement (design/m8-p2-money-movement.md, section 2):
 * `ob/undeposited-funds`, `ob/bank-deposits`, `ob/transfers` (read back and void on `banking/transactions`) and
 * `ob/credit-card-credits`. Responses arrive camelised by `request()`; money goes through `toCents` /
 * `centsToNumber`.
 */
import { ApiError } from '@/lib/api/errors';
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import { request } from '../engine/http';
import type { MoneySource } from './source';
import type {
  BankDeposit,
  BankDepositInput,
  CardCredit,
  CardCreditInput,
  MoneyDocStatus,
  Transfer,
  TransferInput,
  UndepositedItem,
} from './types';

type Id = number | string;
const idOrNull = (v: Id | null | undefined) => (v === null || v === undefined || v === '' ? null : String(v));
const day = (v: unknown) => String(v ?? '').slice(0, 10);
const status = (s: unknown, voidedAt?: unknown): MoneyDocStatus =>
  s === 'voided' || Boolean(voidedAt) ? 'voided' : 'posted';

export interface RawUndepositedItem {
  type: string;
  id: Id;
  date: string;
  number?: string | null;
  referenceNo?: string | null;
  customerId: Id;
  customerName?: string | null;
  amount: number | string;
}

export function mapUndepositedItem(r: RawUndepositedItem): UndepositedItem {
  return {
    type: r.type,
    id: String(r.id),
    key: `${r.type}:${r.id}`,
    date: day(r.date),
    number: str(r.number) ?? '',
    referenceNo: str(r.referenceNo) ?? '',
    customerId: String(r.customerId),
    customerName: str(r.customerName) ?? '',
    amount: toCents(r.amount),
  };
}

export interface RawBankDeposit {
  id: Id;
  depositAccountId: Id;
  depositDate: string;
  referenceNo?: string | null;
  memo?: string | null;
  cashBackAccountId?: Id | null;
  cashBackAmount?: number | string | null;
  cashBackMemo?: string | null;
  total: number | string;
  status?: string;
  voidedAt?: string | null;
  lines?: {
    id: Id;
    type: string;
    sourceId?: Id | null;
    accountId: Id;
    receivedFromId?: Id | null;
    description?: string | null;
    paymentMethod?: string | null;
    referenceNo?: string | null;
    amount: number | string;
  }[];
}

export function mapBankDeposit(r: RawBankDeposit): BankDeposit {
  return {
    id: String(r.id),
    depositAccountId: String(r.depositAccountId),
    depositDate: day(r.depositDate),
    referenceNo: str(r.referenceNo) ?? '',
    memo: str(r.memo) ?? '',
    cashBackAccountId: idOrNull(r.cashBackAccountId),
    cashBackAmount: toCents(r.cashBackAmount),
    cashBackMemo: str(r.cashBackMemo) ?? '',
    total: toCents(r.total),
    status: status(r.status, r.voidedAt),
    lines: (r.lines ?? []).map((l) => ({
      id: String(l.id),
      type: l.type,
      sourceId: idOrNull(l.sourceId),
      accountId: String(l.accountId),
      receivedFromId: idOrNull(l.receivedFromId),
      description: str(l.description) ?? '',
      paymentMethod: str(l.paymentMethod) ?? '',
      referenceNo: str(l.referenceNo) ?? '',
      amount: toCents(l.amount),
    })),
  };
}

/** POST ob/bank-deposits body (camelCase is accepted); blanks are left out. */
export function bankDepositBody(input: BankDepositInput): Record<string, unknown> {
  const cashBack = input.cashBackAccountId && input.cashBackAmount > 0;
  return {
    depositAccountId: Number(input.depositAccountId),
    depositDate: input.depositDate,
    referenceNo: input.referenceNo || undefined,
    memo: input.memo || undefined,
    items: input.items.map((i) => ({ type: i.type, id: Number(i.id) })),
    lines: input.lines.map((l) => ({
      accountId: Number(l.accountId),
      amount: centsToNumber(l.amount),
      receivedFromId: l.receivedFromId ? Number(l.receivedFromId) : undefined,
      description: l.description || undefined,
      paymentMethod: l.paymentMethod || undefined,
      referenceNo: l.referenceNo || undefined,
    })),
    ...(cashBack
      ? {
          cashBackAccountId: Number(input.cashBackAccountId),
          cashBackAmount: centsToNumber(input.cashBackAmount),
          cashBackMemo: input.cashBackMemo || undefined,
        }
      : {}),
    // fx-3b: only a deposit into a foreign-currency account has a rate.
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

export interface RawCashflowTransaction {
  id: Id;
  date: string;
  amount: number | string;
  description?: string | null;
  referenceNo?: string | null;
  transactionNumber?: string | null;
  cashflowAccountId: Id;
  creditAccountId: Id;
}

/** A cashflow transfer: the engine's `cashflowAccountId` is the from-account, `creditAccountId` the to-account. */
export function mapTransfer(r: RawCashflowTransaction, voided: boolean): Transfer {
  return {
    id: String(r.id),
    date: day(r.date),
    fromAccountId: String(r.cashflowAccountId),
    toAccountId: String(r.creditAccountId),
    amount: toCents(r.amount),
    memo: str(r.description) ?? '',
    referenceNo: str(r.referenceNo) ?? '',
    transactionNumber: str(r.transactionNumber) ?? '',
    status: voided ? 'voided' : 'posted',
  };
}

export function transferBody(input: TransferInput): Record<string, unknown> {
  return {
    kind: input.kind,
    date: input.date,
    fromAccountId: Number(input.fromAccountId),
    toAccountId: Number(input.toAccountId),
    amount: centsToNumber(input.amount),
    memo: input.memo || undefined,
    // fx-3b: a foreign side's rate as a decimal string (the engine also takes home_amount; we send only the rate).
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

export interface RawCardCredit {
  id: Id;
  cardAccountId: Id;
  payeeId?: Id | null;
  creditDate: string;
  referenceNo?: string | null;
  memo?: string | null;
  total: number | string;
  status?: string;
  voidedAt?: string | null;
  lines?: { id: Id; accountId: Id; description?: string | null; amount: number | string }[];
}

export function mapCardCredit(r: RawCardCredit): CardCredit {
  return {
    id: String(r.id),
    cardAccountId: String(r.cardAccountId),
    payeeId: idOrNull(r.payeeId),
    creditDate: day(r.creditDate),
    referenceNo: str(r.referenceNo) ?? '',
    memo: str(r.memo) ?? '',
    total: toCents(r.total),
    status: status(r.status, r.voidedAt),
    lines: (r.lines ?? []).map((l) => ({
      id: String(l.id),
      accountId: String(l.accountId),
      description: str(l.description) ?? '',
      amount: toCents(l.amount),
    })),
  };
}

export function cardCreditBody(input: CardCreditInput): Record<string, unknown> {
  return {
    cardAccountId: Number(input.cardAccountId),
    payeeId: input.payeeId ? Number(input.payeeId) : undefined,
    creditDate: input.creditDate,
    referenceNo: input.referenceNo || undefined,
    memo: input.memo || undefined,
    lines: input.lines.map((l) => ({
      accountId: Number(l.accountId),
      amount: centsToNumber(l.amount),
      description: l.description || undefined,
    })),
  };
}

const idOf = (r: { id?: Id; data?: { id?: Id } }) => String(r.id ?? r.data?.id ?? '');

async function getTransfer(id: string): Promise<Transfer> {
  const [raw, voided] = await Promise.all([
    request<RawCashflowTransaction & { data?: RawCashflowTransaction }>(
      'GET',
      '/api/banking/transactions/{id}',
      { path: { id } },
    ),
    // The void record answers 404 while the transaction is not voided.
    request('GET', '/api/banking/transactions/{id}/void', { path: { id } }).then(
      () => true,
      (err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return false;
        throw err;
      },
    ),
  ]);
  return mapTransfer(raw.data ?? raw, voided);
}

export const engineMoney: MoneySource = {
  async undepositedItems() {
    const res = await request<RawUndepositedItem[]>('GET', '/api/ob/undeposited-funds/items');
    return (res ?? []).map(mapUndepositedItem);
  },
  async bankDeposit(id) {
    return mapBankDeposit(
      await request<RawBankDeposit>('GET', '/api/ob/bank-deposits/{id}', { path: { id } }),
    );
  },
  async saveBankDeposit(input) {
    return mapBankDeposit(
      await request<RawBankDeposit>('POST', '/api/ob/bank-deposits', { body: bankDepositBody(input) }),
    );
  },
  async voidBankDeposit(id) {
    return mapBankDeposit(
      await request<RawBankDeposit>('POST', '/api/ob/bank-deposits/{id}/void', { path: { id }, body: {} }),
    );
  },
  transfer: getTransfer,
  async saveTransfer(input) {
    const res = await request<{ id?: Id; data?: { id?: Id } }>('POST', '/api/ob/transfers', {
      body: transferBody(input),
    });
    return getTransfer(idOf(res));
  },
  async voidTransfer(id) {
    await request('POST', '/api/banking/transactions/{id}/void', { path: { id }, body: {} });
    return getTransfer(id);
  },
  async cardCredit(id) {
    return mapCardCredit(
      await request<RawCardCredit>('GET', '/api/ob/credit-card-credits/{id}', { path: { id } }),
    );
  },
  async saveCardCredit(input) {
    return mapCardCredit(
      await request<RawCardCredit>('POST', '/api/ob/credit-card-credits', { body: cardCreditBody(input) }),
    );
  },
  async voidCardCredit(id) {
    return mapCardCredit(
      await request<RawCardCredit>('POST', '/api/ob/credit-card-credits/{id}/void', {
        path: { id },
        body: {},
      }),
    );
  },
};
