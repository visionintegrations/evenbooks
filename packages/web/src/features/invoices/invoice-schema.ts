import { z } from 'zod';
import { evaluateExpression } from '@/lib/quickmath';
import { computeInvoiceTotals, isSubCent, lineAmount, parseMoney, type InvoiceTotals } from '@/lib/money';
import { daysBetween, formatDate, todayIso } from '@/lib/dates';
import { BUILTIN_TERMS, dueDateForTerm, type PaymentTerm } from '@/lib/terms';
import type { InvoiceDetail, InvoiceInput, InvoiceSummary, InvoiceView, Preferences } from '@/data/types';
import { defaultDocMessage, nextDocNumber } from '@/features/settings/settings-model';

/** One row of the line-item grid. Numeric cells stay strings while editing (QuickMath, partial input). */
export const lineSchema = z.object({
  key: z.string(),
  kind: z.enum(['item', 'subtotal']),
  serviceDate: z.string(),
  productId: z.string(),
  description: z.string(),
  qty: z.string(),
  rate: z.string(),
  amount: z.string(),
  taxable: z.boolean(),
});
export type InvoiceLine = z.infer<typeof lineSchema>;

export const NO_LINES_MESSAGE = 'Add at least one product or service line';

export const invoiceSchema = z
  .object({
    customerId: z.string().min(1, 'Choose a customer'),
    email: z.string().trim().email('Enter a valid email').or(z.literal('')),
    cc: z.string(),
    bcc: z.string(),
    billingAddress: z.string(),
    /** Payment term id ('' = no terms). */
    termId: z.string(),
    invoiceDate: z.string().min(1, 'Enter the invoice date'),
    dueDate: z.string().min(1, 'Enter the due date'),
    // Blank = the engine (or the sample layer) assigns the next number.
    invoiceNo: z.string().trim().max(255),
    tags: z.string(),
    poNumber: z.string(),
    salesRep: z.string(),
    lines: z.array(lineSchema),
    discountKind: z.enum(['percent', 'value']),
    discountValue: z.string(),
    taxRateId: z.string(),
    messageOnInvoice: z.string(),
    messageOnStatement: z.string(),
  })
  .superRefine((v, ctx) => {
    const items = v.lines.filter((l) => l.kind === 'item' && (l.productId || l.description || l.amount));
    if (items.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lines'],
        message: NO_LINES_MESSAGE,
      });
    }
    v.lines.forEach((l, i) => {
      if (l.kind === 'item' && !l.productId && (l.description || l.amount || l.qty || l.rate)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['lines'],
          message: `Choose a product or service on line ${i + 1}`,
        });
      }
    });
    if (v.discountKind === 'percent' && (cellNumber(v.discountValue) ?? 0) > 100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['discountValue'],
        message: 'A discount can’t be more than 100%',
      });
    }
    if (v.dueDate && v.invoiceDate && v.dueDate < v.invoiceDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dueDate'],
        message: 'Due date is before the invoice date',
      });
    }
  });
export type InvoiceValues = z.infer<typeof invoiceSchema>;

let keySeq = 0;
export const newLine = (): InvoiceLine => ({
  key: `l${++keySeq}`,
  kind: 'item',
  serviceDate: '',
  productId: '',
  description: '',
  qty: '',
  rate: '',
  amount: '',
  taxable: false,
});

export const subtotalLine = (): InvoiceLine => ({ ...newLine(), kind: 'subtotal' });

const NET_30 = BUILTIN_TERMS[2]!;

export function defaultInvoice(
  invoiceNo: string,
  now = new Date(),
  /** `null` = no terms (due on the invoice date); omitted = Net 30 (built-in list). */
  term: PaymentTerm | null = NET_30,
): InvoiceValues {
  const today = todayIso(now);
  return {
    customerId: '',
    email: '',
    cc: '',
    bcc: '',
    billingAddress: '',
    termId: term?.id ?? '',
    invoiceDate: today,
    dueDate: dueDateForTerm(today, term),
    invoiceNo,
    tags: '',
    poNumber: '',
    salesRep: '',
    lines: [newLine(), newLine()], // QBO starts with 2 blank rows
    discountKind: 'percent',
    discountValue: '',
    taxRateId: '',
    messageOnInvoice: '',
    messageOnStatement: '',
  };
}

/**
 * A new invoice from Settings → Sales (G39): the next invoice number (blank when the user numbers invoices) and the
 * default message. Without settings both are blank and the engine numbers the invoice on save.
 */
export function defaultNewInvoice(
  prefs: Preferences | undefined,
  now = new Date(),
  term: PaymentTerm | null = NET_30,
): InvoiceValues {
  return {
    ...defaultInvoice(nextDocNumber(prefs, 'invoice'), now, term),
    messageOnInvoice: defaultDocMessage(prefs, 'invoice'),
  };
}

/** Evaluate a QuickMath cell; returns the cleaned number or null. */
export function cellNumber(text: string): number | null {
  if (text.trim() === '') return null;
  return evaluateExpression(text);
}

/** Amount of a line in cents, preferring qty × rate when both are present. */
export function lineCents(l: InvoiceLine): number {
  if (l.kind === 'subtotal') return 0;
  const qty = cellNumber(l.qty);
  const rate = cellNumber(l.rate);
  if (qty !== null && rate !== null) {
    // Scale through a fixed-precision string so 1.005 × 100 is 100.5, not 100.49999…
    return lineAmount(Number(qty.toFixed(6)), Number((rate * 100).toFixed(6)));
  }
  const amt = cellNumber(l.amount);
  return amt === null ? 0 : (parseMoney(amt.toFixed(4)) ?? 0);
}

/** Qty × rate is a fraction of a cent: the line gets a warning (the engine doesn't round it). */
export function lineSubCent(l: InvoiceLine): boolean {
  if (l.kind === 'subtotal') return false;
  const qty = cellNumber(l.qty);
  const rate = cellNumber(l.rate);
  if (qty === null || rate === null) return false;
  return isSubCent(Number(qty.toFixed(6)), Number((rate * 100).toFixed(6)));
}

/** Subtotal rows show the sum of item rows since the previous subtotal. */
export function subtotalFor(lines: InvoiceLine[], index: number): number {
  let sum = 0;
  for (let i = index - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l || l.kind === 'subtotal') break;
    sum += lineCents(l);
  }
  return sum;
}

export function totalsFor(
  v: Pick<InvoiceValues, 'lines' | 'discountKind' | 'discountValue'>,
  taxRatePercent: number,
): InvoiceTotals {
  const raw = cellNumber(v.discountValue) ?? 0;
  // A percent discount is capped at 100% (the form also refuses more on save).
  const discountNum = v.discountKind === 'percent' ? Math.min(Math.max(raw, 0), 100) : raw;
  return computeInvoiceTotals({
    lines: v.lines.map((l) => ({
      amount: lineCents(l),
      taxable: l.taxable,
      isSubtotal: l.kind === 'subtotal',
    })),
    discount: {
      kind: v.discountKind,
      value: v.discountKind === 'percent' ? discountNum : Math.round(discountNum * 100),
    },
    taxRatePercent,
  });
}

/** Format a number for a grid cell: up to 2 decimals for money, up to 4 for qty. */
export const fmtCell = (n: number, maxDecimals = 2) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: maxDecimals === 2 ? 2 : 0,
    maximumFractionDigits: maxDecimals,
    useGrouping: false,
  });

/** Form values → the data-source input. `sendTerms` is false when the terms list is the built-in fallback. */
export function toInvoiceInput(v: InvoiceValues, opts: { sendTerms: boolean }): InvoiceInput {
  const discountNum = cellNumber(v.discountValue) ?? 0;
  return {
    customerId: v.customerId,
    invoiceDate: v.invoiceDate,
    dueDate: v.dueDate,
    invoiceNo: v.invoiceNo,
    ...(opts.sendTerms ? { termId: v.termId || null } : {}),
    poNumber: v.poNumber.trim(),
    message: v.messageOnInvoice.trim(),
    discount: discountNum > 0 ? { kind: v.discountKind, value: discountNum } : null,
    lines: v.lines
      .filter((l) => l.kind === 'item' && l.productId)
      .map((l) => {
        const qty = cellNumber(l.qty);
        const rate = cellNumber(l.rate);
        const amount = cellNumber(l.amount);
        // Amount-only lines post as qty 1 at that amount (QBO does the same).
        const q = qty ?? 1;
        const r = rate ?? (amount !== null && q ? amount / q : 0);
        return {
          productId: l.productId,
          description: l.description,
          qty: Number(q.toFixed(6)),
          rate: Number(r.toFixed(6)),
          taxRateId: l.taxable && v.taxRateId ? v.taxRateId : null,
        };
      }),
  };
}

/** A saved invoice → form values for editing. */
export function fromInvoiceDetail(d: InvoiceDetail): InvoiceValues {
  const base = defaultInvoice(d.invoiceNo);
  const taxRateId = d.lines.find((l) => l.taxRateId)?.taxRateId ?? '';
  return {
    ...base,
    customerId: d.customerId,
    termId: d.termId ?? '',
    invoiceDate: d.invoiceDate,
    dueDate: d.dueDate,
    invoiceNo: d.invoiceNo,
    poNumber: d.poNumber,
    messageOnInvoice: d.message,
    discountKind: d.discount?.kind ?? 'percent',
    discountValue: d.discount ? String(d.discount.value) : '',
    taxRateId,
    lines: [
      ...d.lines.map((l) => ({
        ...newLine(),
        productId: l.productId,
        description: l.description,
        qty: fmtCell(l.qty, 4),
        rate: fmtCell(l.rate, 4),
        amount: fmtCell(l.amount / 100),
        taxable: Boolean(l.taxRateId),
      })),
      newLine(),
    ],
  };
}

export type StatusTone = 'danger' | 'warning' | 'positive' | 'neutral' | 'info';

/** Invoices list status (spec 4.5): Paid · Overdue n days · Partially paid · Due today · Due in n days. */
export function invoiceStatus(inv: InvoiceSummary, today = todayIso()): { label: string; tone: StatusTone } {
  if (inv.total > 0 && inv.balance <= 0) return { label: 'Paid', tone: 'positive' };
  if (!inv.delivered) return { label: 'Draft', tone: 'neutral' };
  const days = daysBetween(today, inv.dueDate);
  if (days < 0) {
    const n = -days;
    return { label: `Overdue ${n} ${n === 1 ? 'day' : 'days'}`, tone: 'danger' };
  }
  if (inv.paid > 0) return { label: 'Partially paid', tone: 'info' };
  if (days === 0) return { label: 'Due today', tone: 'warning' };
  return { label: `Due in ${days} ${days === 1 ? 'day' : 'days'}`, tone: 'neutral' };
}

export interface ViewedLabel {
  /** Second line under the list status, e.g. "Viewed 12/14/2026" (last view). */
  line: string;
  /** Tooltip: first view and how often. */
  title: string;
  /** Invoice page header: "Viewed on <first>", plus ", last viewed <date>" when the days differ. */
  header: string;
}

/**
 * M7e V4: the "Viewed" line under an invoice's status. It never replaces the status (Paid stays Paid). Only a sent,
 * not-voided invoice that was opened shows it; a draft or a voided invoice (a void zeroes the amounts) shows none.
 */
export function viewedLabel(inv: InvoiceSummary, view: InvoiceView | undefined): ViewedLabel | null {
  if (!view || view.viewCount <= 0 || !view.lastViewedAt) return null;
  if (!inv.delivered || inv.total <= 0) return null;
  const last = formatDate(view.lastViewedAt.slice(0, 10));
  const first = formatDate((view.firstViewedAt ?? view.lastViewedAt).slice(0, 10));
  const times = view.viewCount === 1 ? 'once' : `${view.viewCount} times`;
  return {
    line: `Viewed ${last}`,
    title: `First viewed ${first}. Opened ${times}.`,
    header: first === last ? `Viewed on ${first}` : `Viewed on ${first}, last viewed ${last}`,
  };
}

/**
 * Resolver result for an invoice that carries picked delayed charges/credits or billable expenses: the engine adds
 * their lines on save, so "no product line" is not an error. Other errors are kept.
 */
export function withoutNoLinesError<R extends { values: object; errors: object }>(r: R, values: object): R {
  const { lines, ...rest } = r.errors as Record<string, { message?: string; root?: { message?: string } }>;
  const message = lines?.message ?? lines?.root?.message;
  if (message !== NO_LINES_MESSAGE) return r;
  return (Object.keys(rest).length ? { values: {}, errors: rest } : { values, errors: {} }) as unknown as R;
}
