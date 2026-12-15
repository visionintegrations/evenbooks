/**
 * Estimate form values. The estimate form reuses the invoice form's values and line grid (same QBO layout):
 * `invoiceDate` holds the estimate date, `dueDate` the expiration date, `invoiceNo` the estimate no. and
 * `messageOnInvoice` the message displayed on the estimate. Validation messages are reworded for estimates.
 */
import { zodResolver } from '@hookform/resolvers/zod';
import type { FieldErrors, Resolver } from 'react-hook-form';
import type { EstimateDetail, EstimateInput } from '@/data/sales-docs';
import type { Preferences } from '@/data/types';
import { addDays, todayIso } from '@/lib/dates';
import {
  cellNumber,
  defaultInvoice,
  fromInvoiceDetail,
  invoiceSchema,
  toInvoiceInput,
  type InvoiceValues,
} from '@/features/invoices/invoice-schema';
import { defaultDocMessage, nextDocNumber } from '@/features/settings/settings-model';

const REWORD: Record<string, string> = {
  'Enter the invoice date': 'Enter the estimate date',
  'Enter the due date': 'Enter the expiration date',
  'Due date is before the invoice date': 'Expiration date is before the estimate date',
};

export function rewordErrors(errors: FieldErrors<InvoiceValues>): FieldErrors<InvoiceValues> {
  for (const err of Object.values(errors)) {
    const e = err as { message?: string } | undefined;
    if (e?.message && REWORD[e.message]) e.message = REWORD[e.message];
  }
  return errors;
}

const base = zodResolver(invoiceSchema);
export const estimateResolver: Resolver<InvoiceValues> = async (values, ctx, opts) => {
  const r = await base(values, ctx, opts);
  rewordErrors(r.errors);
  return r;
};

/**
 * A new estimate: today, expiring in 30 days, no terms (estimates have none). With Settings loaded (G39) the
 * number is the next estimate number (blank when the user numbers estimates) and the message is the default one.
 */
export function defaultEstimate(now = new Date(), prefs?: Preferences): InvoiceValues {
  const today = todayIso(now);
  return {
    ...defaultInvoice(nextDocNumber(prefs, 'estimate'), now, null),
    dueDate: addDays(today, 30),
    messageOnInvoice: defaultDocMessage(prefs, 'estimate'),
  };
}

export function fromEstimateDetail(d: EstimateDetail): InvoiceValues {
  return {
    ...fromInvoiceDetail({
      id: d.id,
      invoiceNo: d.estimateNo,
      customerId: d.customerId,
      customerName: '',
      invoiceDate: d.estimateDate,
      dueDate: d.expirationDate,
      total: d.total,
      balance: d.total,
      paid: 0,
      delivered: true,
      termId: null,
      poNumber: '',
      message: d.message,
      discount: d.discount,
      lines: d.lines,
      subtotal: d.subtotal,
    }),
    termId: '',
  };
}

export function toEstimateInput(v: InvoiceValues, memo: string): EstimateInput {
  const inv = toInvoiceInput(v, { sendTerms: false });
  const discountNum = cellNumber(v.discountValue) ?? 0;
  return {
    customerId: inv.customerId,
    estimateDate: inv.invoiceDate,
    expirationDate: inv.dueDate,
    estimateNo: inv.invoiceNo,
    message: inv.message,
    memo: memo.trim(),
    discount: discountNum > 0 ? { kind: v.discountKind, value: discountNum } : null,
    lines: inv.lines,
  };
}

/** Prefill a new invoice from an estimate (full conversion): customer, lines, discount and message. */
export function invoiceFromEstimate(d: EstimateDetail, invoice: InvoiceValues): InvoiceValues {
  const e = fromEstimateDetail(d);
  return {
    ...invoice,
    customerId: d.customerId,
    lines: e.lines,
    discountKind: e.discountKind,
    discountValue: e.discountValue,
    taxRateId: e.taxRateId,
    messageOnInvoice: d.message,
  };
}
