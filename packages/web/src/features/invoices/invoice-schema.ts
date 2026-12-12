import { z } from 'zod';
import { evaluateExpression } from '@/lib/quickmath';
import { computeInvoiceTotals, lineAmount, parseMoney, type InvoiceTotals } from '@/lib/money';
import { dueDateFor, todayIso, type Terms } from '@/lib/dates';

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

export const invoiceSchema = z
  .object({
    customerId: z.string().min(1, 'Choose a customer'),
    email: z.string().trim().email('Enter a valid email').or(z.literal('')),
    cc: z.string(),
    bcc: z.string(),
    billingAddress: z.string(),
    terms: z.enum(['due_on_receipt', 'net_15', 'net_30', 'net_60']),
    invoiceDate: z.string().min(1, 'Enter the invoice date'),
    dueDate: z.string().min(1, 'Enter the due date'),
    invoiceNo: z.string().min(1, 'Enter an invoice number'),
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
        message: 'Add at least one product or service line',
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

export function defaultInvoice(invoiceNo: string, now = new Date()): InvoiceValues {
  const today = todayIso(now);
  const terms: Terms = 'net_30';
  return {
    customerId: '',
    email: '',
    cc: '',
    bcc: '',
    billingAddress: '',
    terms,
    invoiceDate: today,
    dueDate: dueDateFor(today, terms),
    invoiceNo,
    tags: '',
    poNumber: '',
    salesRep: '',
    lines: [newLine(), newLine()], // QBO starts with 2 blank rows
    discountKind: 'percent',
    discountValue: '',
    taxRateId: 'county',
    messageOnInvoice: '',
    messageOnStatement: '',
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
  const discountNum = cellNumber(v.discountValue) ?? 0;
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
