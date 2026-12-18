/**
 * P4c paid-at-sale forms (design/p4-credits-paid-at-sale.md): sales receipts and refund receipts, plus the credit
 * memo rows of the sales lists. A seam of its own like `moneyDs()`: `sfs()` picks the sample-data mock or the
 * engine at call time. Integer cents, `YYYY-MM-DD` dates, string ids, like `data/types.ts`.
 */
import { mockSalesForms } from '@/mocks/sales-forms';
import type { Cents } from '@/lib/money';
import type { DocFxFields, PaymentInput } from './types';
import { isSampleData } from './source';
import { engineSalesForms } from './engine/sales-forms';

/** Payment methods the engine stores beside a receipt (D7). Informational: they post nothing. */
export const PAYMENT_METHODS = [
  ['cash', 'Cash'],
  ['check', 'Check'],
  ['credit_card', 'Credit card'],
  ['debit_card', 'Debit card'],
  ['bank_transfer', 'Bank transfer'],
  ['other', 'Other'],
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number][0];

export interface SalesFormLineInput {
  productId: string;
  description: string;
  qty: number;
  rate: number;
  /** The tax rate of a taxable line; null = not taxed. */
  taxRateId: string | null;
}

export interface SalesFormLine extends SalesFormLineInput {
  amount: Cents;
}

/** What both receipts share: the customer, lines, discount and text. Location and Class tag every line (A2). */
export interface SalesDocInput {
  customerId: string;
  date: string;
  /** Blank = the engine assigns the next number. */
  number: string;
  lines: SalesFormLineInput[];
  discount: { kind: 'percent' | 'value'; value: number } | null;
  /** Message on the receipt (printed for the customer). */
  message: string;
  /** Note for statements / memo. */
  memo: string;
  paymentMethod: PaymentMethod | null;
  classId: string | null;
  locationId: string | null;
  /** M8-FX slice 3: home units per 1 foreign unit (decimal string); only on a foreign document. */
  exchangeRate?: string;
}

export interface SalesReceiptInput extends SalesDocInput {
  depositAccountId: string;
  referenceNo: string;
}

export interface RefundReceiptInput extends SalesDocInput {
  refundAccountId: string;
  /** Check no. (bank accounts); stored only. */
  checkNumber: string;
}

interface SavedDoc {
  id: string;
  customerId: string;
  customerName: string;
  date: string;
  number: string;
  lines: SalesFormLine[];
  discount: { kind: 'percent' | 'value'; value: number } | null;
  message: string;
  memo: string;
  paymentMethod: PaymentMethod | null;
  classId: string | null;
  locationId: string | null;
  total: Cents;
  voided: boolean;
  /** M8-FX slice 3: the stored rate as text ('' when none). */
  exchangeRate?: string;
}

export interface SalesReceipt extends SavedDoc {
  depositAccountId: string;
  referenceNo: string;
}

export interface RefundReceipt extends SavedDoc {
  refundAccountId: string;
  checkNumber: string;
}

/** The only fields a saved refund receipt can change (D3): text, never money. */
export interface RefundReceiptTextEdit {
  message: string;
  memo: string;
  paymentMethod: PaymentMethod | null;
  checkNumber: string;
}

export interface SalesReceiptSummary extends DocFxFields {
  id: string;
  number: string;
  date: string;
  customerId: string;
  customerName: string;
  total: Cents;
  voided: boolean;
}

export type RefundReceiptSummary = SalesReceiptSummary;

export interface CreditMemoSummary extends SalesReceiptSummary {
  /** Credit not yet applied or refunded. */
  remaining: Cents;
}

/** P4d credit memo: the receipt's fields without payment details; it posts against the customer's A/R. */
export type CreditMemoInput = SalesDocInput;

export interface CreditMemo extends SavedDoc {
  /** Credit not yet applied or refunded. */
  remaining: Cents;
}

/** One invoice a credit memo is applied to (a non-posting link; Remove deletes it). */
export interface CreditApplication {
  id: string;
  invoiceId: string;
  invoiceNo: string;
  amount: Cents;
}

/** A refund paid out of a credit memo (voided, never deleted). */
export interface CreditRefund {
  id: string;
  date: string;
  accountId: string;
  accountName: string;
  referenceNo: string;
  amount: Cents;
  voided: boolean;
}

export interface CreditRefundInput {
  /** Bank, cash or credit card account the money leaves from (D6). */
  accountId: string;
  date: string;
  amount: Cents;
  referenceNo: string;
  description: string;
}

/** A customer credit Receive payment can use: an open credit memo or an unapplied payment (A5). */
export interface OpenCredit {
  kind: 'credit-memo' | 'payment';
  id: string;
  number: string;
  date: string;
  /** The document's total (Original amount). */
  total: Cents;
  /** What is still free to use (Open balance). */
  remaining: Cents;
}

/** Credits used by one Receive payment save: per credit, the amount per invoice. */
export interface CreditUse {
  kind: OpenCredit['kind'];
  creditId: string;
  entries: { invoiceId: string; amount: Cents }[];
}

export interface ReceivePaymentWithCreditsInput {
  customerId: string;
  /** Null when the credits alone settle the invoices. */
  payment: PaymentInput | null;
  credits: CreditUse[];
}

export interface SalesFormsSource {
  salesReceipts(opts?: { customerId?: string }): Promise<SalesReceiptSummary[]>;
  salesReceipt(id: string): Promise<SalesReceipt>;
  /**
   * Posts the receipt (always closed, D8), then stores its payment method. `paymentDetailsSaved` is false when
   * the receipt saved but the second call failed (the receipt stays; the form says so).
   */
  createSalesReceipt(
    input: SalesReceiptInput,
    idempotencyKey: string,
  ): Promise<{ receipt: SalesReceipt; paymentDetailsSaved: boolean }>;
  voidSalesReceipt(id: string, reason: string): Promise<void>;
  refundReceipts(opts?: { customerId?: string }): Promise<RefundReceiptSummary[]>;
  refundReceipt(id: string): Promise<RefundReceipt>;
  /** Credit and refund in one engine transaction: both or neither. */
  createRefundReceipt(input: RefundReceiptInput, idempotencyKey: string): Promise<RefundReceipt>;
  editRefundReceipt(id: string, edit: RefundReceiptTextEdit): Promise<RefundReceipt>;
  /** Voids both halves in one engine transaction. */
  voidRefundReceipt(id: string, reason: string): Promise<void>;
  /** Credit memos, without the ones a refund receipt owns (they show as the refund receipt). */
  /** `all`: every credit memo, not only the first page. */
  creditMemos(opts?: { customerId?: string; all?: boolean }): Promise<CreditMemoSummary[]>;
  creditMemo(id: string): Promise<CreditMemo>;
  /** Posts the credit memo (always open, D8). */
  createCreditMemo(input: CreditMemoInput, idempotencyKey: string): Promise<CreditMemo>;
  voidCreditMemo(id: string, reason: string): Promise<void>;
  /** Where the credit went: invoices it is applied to and refunds paid out of it. */
  creditMemoActivity(id: string): Promise<{ applied: CreditApplication[]; refunds: CreditRefund[] }>;
  /** `idempotencyKey`: one per Apply click, so a retried request cannot apply the credit twice. */
  applyCreditMemo(
    id: string,
    entries: { invoiceId: string; amount: Cents }[],
    idempotencyKey: string,
  ): Promise<void>;
  /** Unapply: deletes the link row, the invoice is open again (no GL). */
  removeCreditApplication(applicationId: string): Promise<void>;
  /** `idempotencyKey`: one per Save click, so a retried request cannot pay the refund twice. */
  refundCreditMemo(id: string, input: CreditRefundInput, idempotencyKey: string): Promise<void>;
  voidCreditRefund(refundId: string, reason: string): Promise<void>;
  /** Open credit memos and unapplied payments of a customer, oldest first. */
  customerCredits(customerId: string): Promise<OpenCredit[]>;
  /** One engine transaction: credits applied first, then the payment (D5). */
  receivePaymentWithCredits(
    input: ReceivePaymentWithCreditsInput,
    idempotencyKey: string,
  ): Promise<{ paymentId: string | null }>;
}

export function sfs(): SalesFormsSource {
  return isSampleData() ? mockSalesForms : engineSalesForms;
}

/** One key per Save click: a double click or a network retry then returns the first result. */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
