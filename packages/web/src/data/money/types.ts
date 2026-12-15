/**
 * M8 P2 money movement (design/m8-p2-money-movement.md): bank deposits, transfers, pay down credit card and
 * credit card credits. Integer cents, `YYYY-MM-DD` dates, string ids, like `data/types.ts`.
 */
import type { Cents } from '@/lib/money';

/** One payment, sales receipt or customer deposit waiting in Undeposited Funds. */
export interface UndepositedItem {
  /** `payment_received`, `sale_receipt` or `customer_deposit`. */
  type: string;
  id: string;
  /** `type:id`, unique across types (ids repeat between types). */
  key: string;
  date: string;
  number: string;
  referenceNo: string;
  customerId: string;
  customerName: string;
  amount: Cents;
}

/** An "Add funds" line: money from somewhere other than Undeposited Funds. Negative takes money out. */
export interface BankDepositLineInput {
  receivedFromId: string | null;
  accountId: string;
  description: string;
  paymentMethod: string;
  referenceNo: string;
  amount: Cents;
}

export interface BankDepositInput {
  depositAccountId: string;
  depositDate: string;
  referenceNo: string;
  memo: string;
  items: { type: string; id: string }[];
  lines: BankDepositLineInput[];
  cashBackAccountId: string | null;
  cashBackAmount: Cents;
  cashBackMemo: string;
  /** fx-3b: the rate of a deposit into a foreign-currency account (lines and cash back are in its currency). */
  exchangeRate?: string;
}

export interface BankDepositLine {
  id: string;
  /** `payment_received`, `sale_receipt`, `customer_deposit` or `other`. */
  type: string;
  sourceId: string | null;
  accountId: string;
  receivedFromId: string | null;
  description: string;
  paymentMethod: string;
  referenceNo: string;
  amount: Cents;
}

export type MoneyDocStatus = 'posted' | 'voided';

export interface BankDeposit {
  id: string;
  depositAccountId: string;
  depositDate: string;
  referenceNo: string;
  memo: string;
  cashBackAccountId: string | null;
  cashBackAmount: Cents;
  cashBackMemo: string;
  total: Cents;
  status: MoneyDocStatus;
  lines: BankDepositLine[];
}

export type TransferKind = 'transfer' | 'pay_down_credit_card';

export interface TransferInput {
  kind: TransferKind;
  date: string;
  fromAccountId: string;
  toAccountId: string;
  amount: Cents;
  memo: string;
  /**
   * fx-3b: home units per 1 foreign unit (decimal string) when one side is a foreign-currency account; `amount` is
   * then in that currency. Absent between home accounts.
   */
  exchangeRate?: string;
}

/** A posted transfer or credit card payment (an engine cashflow transaction). */
export interface Transfer {
  id: string;
  date: string;
  fromAccountId: string;
  toAccountId: string;
  /** The engine zeroes the amount of a voided transaction. */
  amount: Cents;
  memo: string;
  referenceNo: string;
  transactionNumber: string;
  status: MoneyDocStatus;
}

export interface CardCreditLineInput {
  accountId: string;
  description: string;
  amount: Cents;
}

export interface CardCreditInput {
  cardAccountId: string;
  payeeId: string | null;
  creditDate: string;
  referenceNo: string;
  memo: string;
  lines: CardCreditLineInput[];
}

export interface CardCredit {
  id: string;
  cardAccountId: string;
  payeeId: string | null;
  creditDate: string;
  referenceNo: string;
  memo: string;
  total: Cents;
  status: MoneyDocStatus;
  lines: (CardCreditLineInput & { id: string })[];
}
