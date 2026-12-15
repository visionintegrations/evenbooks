/**
 * Pure rules of the P4c paid-at-sale forms (design/p4-credits-paid-at-sale.md, "Web"): the per-kind
 * configuration, the zod schema, totals (with tax) and the mapping to the data-source inputs. The line grid and
 * the totals arithmetic are the invoice's (`invoice-schema.ts`), so a receipt adds up exactly like an invoice.
 */
import { z } from 'zod';
import type {
  CreditMemo,
  CreditMemoInput,
  PaymentMethod,
  RefundReceipt,
  RefundReceiptInput,
  RefundReceiptTextEdit,
  SalesDocInput,
  SalesReceipt,
  SalesReceiptInput,
} from '@/data/sales-forms';
import type { Account, DepositAccount, Preferences } from '@/data/types';
import { todayIso } from '@/lib/dates';
import {
  cellNumber,
  fmtCell,
  lineSchema,
  newLine,
  NO_LINES_MESSAGE,
  totalsFor,
  type InvoiceLine,
} from '@/features/invoices/invoice-schema';
import {
  defaultDocMessage,
  nextDocNumber,
  SALES_DOC_PREFS,
  type SalesDocKind,
} from '@/features/settings/settings-model';

export type SalesFormKind = 'sales-receipt' | 'refund-receipt' | 'credit-memo';

export interface SalesFormConfig {
  title: string;
  /** "sales receipt" / "refund receipt", for messages. */
  noun: string;
  dateLabel: string;
  accountLabel: string;
  /** Label of the big amount and the last totals row. */
  totalLabel: string;
  messageLabel: string;
  listPath: string;
  /** Engine ability subject (the refund receipt is a credit note plus its refund). */
  subject: 'SaleReceipt' | 'CreditNote';
}

export const SALES_FORM_CONFIG: Record<SalesFormKind, SalesFormConfig> = {
  'sales-receipt': {
    title: 'Sales receipt',
    noun: 'sales receipt',
    dateLabel: 'Sales receipt date',
    accountLabel: 'Deposit to',
    totalLabel: 'Amount paid',
    messageLabel: 'Message on receipt',
    listPath: '/sales/all',
    subject: 'SaleReceipt',
  },
  'refund-receipt': {
    title: 'Refund receipt',
    noun: 'refund receipt',
    dateLabel: 'Refund receipt date',
    accountLabel: 'Refund from',
    totalLabel: 'Total refunded',
    messageLabel: 'Message on refund receipt',
    listPath: '/sales/all',
    subject: 'CreditNote',
  },
  'credit-memo': {
    title: 'Credit memo',
    noun: 'credit memo',
    dateLabel: 'Credit memo date',
    accountLabel: '',
    totalLabel: 'Total credit',
    messageLabel: 'Message on credit memo',
    listPath: '/sales/all',
    subject: 'CreditNote',
  },
};

/** Our own wording for a saved credit memo (amounts are fixed once it posts). */
export const CREDIT_MEMO_LOCKED_HINT =
  'Amounts on a saved credit memo can’t change. To correct it, void it and enter a new one.';

/** Our own wording for the read-only amounts of a saved refund receipt (design Q2). */
export const REFUND_LOCKED_HINT = 'To change amounts, void this refund receipt and enter a new one.';
export const RECEIPT_LOCKED_HINT = 'To change a saved sales receipt, void it and enter it again.';

const salesFormObject = z.object({
  customerId: z.string().min(1, 'Choose a customer'),
  date: z.string().min(1, 'Enter the date'),
  number: z.string().trim().max(255),
  paymentMethod: z.string(),
  referenceNo: z.string().max(255),
  checkNumber: z.string().max(20, 'A check no. can be at most 20 characters'),
  accountId: z.string().min(1, 'Choose an account'),
  classId: z.string(),
  locationId: z.string(),
  lines: z.array(lineSchema),
  discountKind: z.enum(['percent', 'value']),
  discountValue: z.string(),
  taxRateId: z.string(),
  message: z.string(),
  memo: z.string(),
});

function refineSalesForm(v: z.infer<typeof salesFormObject>, ctx: z.RefinementCtx) {
  const items = v.lines.filter((l) => l.kind === 'item' && (l.productId || l.description || l.amount));
  if (items.length === 0)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: NO_LINES_MESSAGE });
  v.lines.forEach((l, i) => {
    if (l.kind === 'item' && !l.productId && (l.description || l.amount || l.qty || l.rate))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lines'],
        message: `Choose a product or service on line ${i + 1}`,
      });
  });
  if (v.discountKind === 'percent' && (cellNumber(v.discountValue) ?? 0) > 100)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['discountValue'],
      message: 'A discount can’t be more than 100%',
    });
}

export const salesFormSchema = salesFormObject.superRefine(refineSalesForm);

/** A credit memo has no deposit or refund account. */
export const creditMemoSchema = salesFormObject
  .extend({ accountId: z.string() })
  .superRefine(refineSalesForm);

export const schemaFor = (kind: SalesFormKind) =>
  kind === 'credit-memo' ? creditMemoSchema : salesFormSchema;

export type SalesFormValues = z.infer<typeof salesFormSchema>;

export function defaultSalesForm(accountId = '', now = new Date()): SalesFormValues {
  return {
    customerId: '',
    date: todayIso(now),
    number: '',
    paymentMethod: '',
    referenceNo: '',
    checkNumber: '',
    accountId,
    classId: '',
    locationId: '',
    lines: [newLine(), newLine()],
    discountKind: 'percent',
    discountValue: '',
    taxRateId: '',
    message: '',
    memo: '',
  };
}

/** The Settings → Sales form type (G39) whose numbering and default message a new form of this kind uses. */
const SETTINGS_KIND: Partial<Record<SalesFormKind, SalesDocKind>> = {
  'sales-receipt': 'receipt',
  'credit-memo': 'creditMemo',
};

/** Whether a new form of this kind takes its number and message from Settings (refund receipts don't). */
export const usesSalesSettings = (kind: SalesFormKind) => SETTINGS_KIND[kind] !== undefined;

/**
 * A new form's number and message from Settings (G39): the next number while the engine numbers this form (blank
 * when the user types each number) and the default message. Blank without settings; the engine then numbers it.
 */
export function salesFormSettingsDefaults(
  kind: SalesFormKind,
  prefs: Preferences | undefined,
): Pick<SalesFormValues, 'number' | 'message'> {
  const docKind = SETTINGS_KIND[kind];
  if (!docKind) return { number: '', message: '' };
  return { number: nextDocNumber(prefs, docKind), message: defaultDocMessage(prefs, docKind) };
}

/**
 * Settings with this kind's auto-numbering turned off, so a new form keeps the default message but leaves the
 * number blank (used when a fresh read of the next number fails).
 */
export function withoutAutoNumber(prefs: Preferences, kind: SalesFormKind): Preferences {
  const docKind = SETTINGS_KIND[kind];
  return docKind ? { ...prefs, [SALES_DOC_PREFS[docKind].auto]: false } : prefs;
}

/** Subtotal, discount, tax and total in cents, the invoice's way (one tax rate on the taxable lines). */
export function salesFormTotals(
  v: Pick<SalesFormValues, 'lines' | 'discountKind' | 'discountValue'>,
  taxRate: number,
) {
  return totalsFor(v, taxRate);
}

function linesFor(v: SalesFormValues) {
  return v.lines
    .filter((l) => l.kind === 'item' && l.productId)
    .map((l) => {
      const qty = cellNumber(l.qty);
      const rate = cellNumber(l.rate);
      const amount = cellNumber(l.amount);
      // Amount-only lines post as qty 1 at that amount, as on the invoice.
      const q = qty ?? 1;
      const r = rate ?? (amount !== null && q ? amount / q : 0);
      return {
        productId: l.productId,
        description: l.description,
        qty: Number(q.toFixed(6)),
        rate: Number(r.toFixed(6)),
        taxRateId: l.taxable && v.taxRateId ? v.taxRateId : null,
      };
    });
}

function docInput(v: SalesFormValues): SalesDocInput {
  const discount = cellNumber(v.discountValue) ?? 0;
  return {
    customerId: v.customerId,
    date: v.date,
    number: v.number.trim(),
    lines: linesFor(v),
    discount: discount > 0 ? { kind: v.discountKind, value: discount } : null,
    message: v.message.trim(),
    memo: v.memo.trim(),
    paymentMethod: (v.paymentMethod || null) as PaymentMethod | null,
    classId: v.classId || null,
    locationId: v.locationId || null,
  };
}

export function toSalesReceiptInput(v: SalesFormValues): SalesReceiptInput {
  return { ...docInput(v), depositAccountId: v.accountId, referenceNo: v.referenceNo.trim() };
}

/** `checkAllowed` is false when Refund from is not a bank account: the check no. is then dropped. */
export function toRefundReceiptInput(v: SalesFormValues, checkAllowed: boolean): RefundReceiptInput {
  return {
    ...docInput(v),
    refundAccountId: v.accountId,
    checkNumber: checkAllowed ? v.checkNumber.trim() : '',
  };
}

export function toCreditMemoInput(v: SalesFormValues): CreditMemoInput {
  return { ...docInput(v), paymentMethod: null };
}

export function toRefundReceiptEdit(v: SalesFormValues, checkAllowed: boolean): RefundReceiptTextEdit {
  return {
    message: v.message.trim(),
    memo: v.memo.trim(),
    paymentMethod: (v.paymentMethod || null) as PaymentMethod | null,
    checkNumber: checkAllowed ? v.checkNumber.trim() : '',
  };
}

/** A saved receipt → form values (read-only amounts). The first taxed line's rate is the form's rate. */
export function fromSalesDoc(d: SalesReceipt | RefundReceipt | CreditMemo): SalesFormValues {
  const base = defaultSalesForm();
  const lines: InvoiceLine[] = d.lines.map((l) => ({
    ...newLine(),
    productId: l.productId,
    description: l.description,
    qty: fmtCell(l.qty, 4),
    rate: fmtCell(l.rate, 4),
    amount: fmtCell(l.amount / 100),
    taxable: Boolean(l.taxRateId),
  }));
  return {
    ...base,
    customerId: d.customerId,
    date: d.date,
    number: d.number,
    paymentMethod: d.paymentMethod ?? '',
    referenceNo: 'referenceNo' in d ? d.referenceNo : '',
    checkNumber: 'checkNumber' in d ? d.checkNumber : '',
    accountId: 'depositAccountId' in d ? d.depositAccountId : 'refundAccountId' in d ? d.refundAccountId : '',
    classId: d.classId ?? '',
    locationId: d.locationId ?? '',
    lines,
    discountKind: d.discount?.kind ?? 'percent',
    discountValue: d.discount ? String(d.discount.value) : '',
    taxRateId: d.lines.find((l) => l.taxRateId)?.taxRateId ?? '',
    message: d.message,
    memo: d.memo,
  };
}

/** Deposit to: bank and cash accounts, Undeposited Funds first and the default (design "Sales receipt"). */
export function depositChoices(accounts: DepositAccount[]): { options: DepositAccount[]; defaultId: string } {
  const options = [...accounts].sort(
    (a, b) => Number(b.isUndepositedFunds) - Number(a.isUndepositedFunds) || a.name.localeCompare(b.name),
  );
  return { options, defaultId: options[0]?.id ?? '' };
}

const REFUND_TYPES = new Set(['bank', 'cash', 'credit-card']);

/** Refund from: active bank, cash and credit card accounts, never Undeposited Funds (D6). */
export function refundChoices(accounts: Account[], undepositedIds: Set<string>): Account[] {
  return accounts
    .filter((a) => a.active && REFUND_TYPES.has(a.accountType) && !undepositedIds.has(a.id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A check no. only makes sense when the money comes out of a bank account. */
export const checkNumberAllowed = (account: Pick<Account, 'accountType'> | undefined) =>
  account?.accountType === 'bank';

/** What the role may do on these forms (the engine's own checks, see the controllers). */
export function salesFormAbilities(can: (subject: string, action: string) => boolean, kind: SalesFormKind) {
  if (kind === 'sales-receipt')
    return {
      create: can('SaleReceipt', 'Create'),
      edit: can('SaleReceipt', 'Edit'),
      void: can('SaleReceipt', 'Delete'),
    };
  if (kind === 'credit-memo')
    return {
      create: can('CreditNote', 'Create'),
      edit: can('CreditNote', 'Edit'),
      void: can('CreditNote', 'Delete'),
    };
  return {
    create: can('CreditNote', 'Create') && can('CreditNote', 'Refund'),
    edit: can('CreditNote', 'Edit'),
    void: can('CreditNote', 'Delete') && can('CreditNote', 'Refund'),
  };
}

/** Problems that block "Apply to invoices" on a credit memo (cents); empty when it can be applied. */
export function applyCreditProblems(
  remaining: number,
  alloc: Record<string, number>,
  invoices: { id: string; invoiceNo: string; balance: number }[],
): string[] {
  const out: string[] = [];
  for (const inv of invoices) {
    const a = alloc[inv.id] ?? 0;
    if (a < 0) out.push(`Invoice ${inv.invoiceNo}: the amount can’t be negative.`);
    else if (a > inv.balance) out.push(`Invoice ${inv.invoiceNo}: the amount is more than its open balance.`);
  }
  const total = invoices.reduce((s, inv) => s + Math.max(alloc[inv.id] ?? 0, 0), 0);
  if (!out.length && total <= 0) out.push('Enter an amount for at least one invoice.');
  if (total > remaining) out.push('The amounts add up to more than the credit left on this memo.');
  return out;
}

/** Problems that block "Give a refund" (cents). */
export function creditRefundProblems(
  remaining: number,
  amount: number | null,
  accountId: string,
  date: string,
): string[] {
  const out: string[] = [];
  if (!accountId) out.push('Choose the account the refund is paid from.');
  if (!date) out.push('Enter the refund date.');
  if (amount === null || amount <= 0) out.push('Enter an amount above zero.');
  else if (amount > remaining) out.push('The refund is more than the credit left on this memo.');
  return out;
}
