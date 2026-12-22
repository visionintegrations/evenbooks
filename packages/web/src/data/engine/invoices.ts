/** Engine invoices (`/api/sale-invoices`) and received payments (`/api/payments-received`). */
import { bool, str, toCents } from '@/lib/api/normalize';
import type {
  InvoiceDetail,
  InvoiceInput,
  InvoiceSummary,
  OpenInvoice,
  PaymentInput,
  PaymentSummary,
} from '../types';
import { LIST_LIMIT } from '../types';
import { docFxFields, storedRateText } from '@/features/currencies/doc-fx';
import { realizedGainLossFrom } from '@/lib/fx';
import { request } from './http';
import { allPages } from './paging';
import { centsToNumber } from '@/lib/api/normalize';
import { attachmentsBody, mapAttachments, type RawAttachment } from '../attachment-wire';

export interface RawInvoice {
  id: number;
  invoiceNo?: string | null;
  customerId: number;
  customer?: { displayName?: string } | null;
  invoiceDate: string;
  dueDate: string;
  total?: number | null;
  subtotal?: number | null;
  dueAmount?: number | null;
  paymentAmount?: number | null;
  taxAmountWithheld?: number | null;
  isDelivered?: boolean | number;
  isOverdue?: boolean | number;
  exchangeRate?: number | string | null;
  currencyCode?: string | null;
  referenceNo?: string | null;
  invoiceMessage?: string | null;
  discount?: number | null;
  discountType?: 'percentage' | 'amount' | null;
  paymentTermId?: number | null;
  entries?: RawEntry[];
  attachments?: RawAttachment[] | null;
  writtenoffAmount?: number | null;
  writtenoffAt?: string | null;
  writtenoffExpenseAccountId?: number | null;
}

interface RawEntry {
  index?: number;
  itemId: number;
  description?: string | null;
  quantity: number;
  rate: number;
  amount?: number | null;
  taxRateId?: number | null;
}

export function mapInvoiceSummary(r: RawInvoice): InvoiceSummary {
  const total = toCents(r.total ?? r.subtotal);
  return {
    id: String(r.id),
    invoiceNo: r.invoiceNo ?? '',
    customerId: String(r.customerId),
    customerName: r.customer?.displayName ?? '',
    invoiceDate: r.invoiceDate,
    dueDate: r.dueDate,
    total,
    balance: r.dueAmount === null || r.dueAmount === undefined ? total : toCents(r.dueAmount),
    paid: toCents(r.paymentAmount),
    delivered: bool(r.isDelivered),
    ...docFxFields(r),
  };
}

export function mapInvoiceDetail(r: RawInvoice): InvoiceDetail {
  const summary = mapInvoiceSummary(r);
  const entries = [...(r.entries ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const subtotal = toCents(r.subtotal);
  return {
    ...summary,
    termId: r.paymentTermId ? String(r.paymentTermId) : null,
    poNumber: str(r.referenceNo) ?? '',
    message: str(r.invoiceMessage) ?? '',
    discount:
      r.discount && Number(r.discount) > 0
        ? { kind: r.discountType === 'amount' ? 'value' : 'percent', value: Number(r.discount) }
        : null,
    lines: entries.map((e) => ({
      productId: String(e.itemId),
      description: e.description ?? '',
      qty: Number(e.quantity),
      rate: Number(e.rate),
      amount: toCents(e.amount ?? Number(e.quantity) * Number(e.rate)),
      taxRateId: e.taxRateId ? String(e.taxRateId) : null,
    })),
    subtotal,
    attachments: mapAttachments(r.attachments),
    writtenOff: r.writtenoffAt
      ? {
          amount: toCents(r.writtenoffAmount),
          date: String(r.writtenoffAt).slice(0, 10),
          expenseAccountId: r.writtenoffExpenseAccountId ? String(r.writtenoffExpenseAccountId) : null,
        }
      : null,
    exchangeRate: storedRateText(r.exchangeRate),
  };
}

/**
 * Body for POST/PUT /api/sale-invoices. `delivered: true` because a saved QuickBooks invoice posts to A/R at
 * once. Extension point: class/location (A2) and other per-invoice fields are added here.
 */
export function invoiceBody(input: InvoiceInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    customerId: Number(input.customerId),
    invoiceDate: input.invoiceDate,
    dueDate: input.dueDate,
    referenceNo: input.poNumber || undefined,
    invoiceMessage: input.message || undefined,
    delivered: true,
    entries: input.lines.map((l, i) => ({
      index: i + 1,
      itemId: Number(l.productId),
      description: l.description,
      quantity: l.qty,
      rate: l.rate,
      ...(l.taxRateId ? { taxRateId: Number(l.taxRateId) } : {}),
    })),
  };
  if (input.invoiceNo.trim()) body.invoiceNo = input.invoiceNo.trim();
  if (input.fromEstimateId) body.fromEstimateId = Number(input.fromEstimateId);
  // M8-FX slice 3: only a foreign invoice carries a rate; home invoices keep their old body.
  if (input.exchangeRate) body.exchangeRate = input.exchangeRate;
  if (input.delayedTransactionIds?.length)
    body.delayedTransactionIds = input.delayedTransactionIds.map(Number);
  if (input.billableCharges?.length)
    body.billableCharges = input.billableCharges.map((c) => ({
      id: Number(c.id),
      ...(c.markupPercent !== undefined ? { markupPercent: c.markupPercent } : {}),
    }));
  if (input.termId !== undefined) body.paymentTermId = input.termId === null ? null : Number(input.termId);
  if (input.discount && input.discount.value > 0) {
    body.discount = input.discount.value;
    body.discountType = input.discount.kind === 'percent' ? 'percentage' : 'amount';
  } else {
    body.discount = 0;
  }
  Object.assign(body, attachmentsBody(input.attachments));
  return body;
}

/** `pagination.total` of a list endpoint (one-row request). */
export async function pageTotal(
  url: '/api/sale-invoices' | '/api/payments-received' | '/api/sale-receipts' | '/api/credit-notes',
): Promise<number> {
  const res = await request<{ pagination?: { total?: number } }>('GET', url, {
    query: { page: 1, page_size: 1 },
  });
  return res.pagination?.total ?? 0;
}

/**
 * Invoice rows, newest first. By default the first `LIST_LIMIT` (the list screens show a "first N" notice); with
 * `all`, every invoice, page by page (figures such as the Customers money bar must count them all).
 */
export async function fetchInvoiceRows(customerId?: string, all = false): Promise<RawInvoice[]> {
  const query = { column_sort_by: 'invoice_date', sort_order: 'desc' };
  const rows = all
    ? (await allPages<RawInvoice>('/api/sale-invoices', query)).rows
    : ((
        await request<{ data: RawInvoice[] }>('GET', '/api/sale-invoices', {
          query: { page: 1, page_size: LIST_LIMIT, ...query },
        })
      ).data ?? []);
  return customerId ? rows.filter((r) => String(r.customerId) === customerId) : rows;
}

export async function listInvoices(
  opts: { customerId?: string; all?: boolean } = {},
): Promise<InvoiceSummary[]> {
  return (await fetchInvoiceRows(opts.customerId, opts.all)).map(mapInvoiceSummary);
}

export async function getInvoice(id: string): Promise<InvoiceDetail> {
  return mapInvoiceDetail(await request<RawInvoice>('GET', '/api/sale-invoices/{id}', { path: { id } }));
}

export async function saveInvoice(
  id: string | null,
  input: InvoiceInput,
): Promise<{ id: string; invoiceNo: string }> {
  const body = invoiceBody(input);
  // Picked delayed charges/credits and billable charges (M7-3b) go through the B3 endpoint, which adds them as
  // lines and closes them.
  const viaDelayed = Boolean(input.delayedTransactionIds?.length || input.billableCharges?.length);
  const saved = id
    ? await request<RawInvoice>(
        'PUT',
        viaDelayed ? '/api/ob/sale-invoices/{id}' : '/api/sale-invoices/{id}',
        {
          path: { id },
          body,
        },
      )
    : await request<RawInvoice>('POST', viaDelayed ? '/api/ob/sale-invoices' : '/api/sale-invoices', {
        body,
      });
  return { id: String(saved.id ?? id), invoiceNo: saved.invoiceNo ?? input.invoiceNo };
}

export async function listOpenInvoices(customerId: string): Promise<OpenInvoice[]> {
  const rows = await request<RawInvoice[]>('GET', '/api/sale-invoices/receivable', {
    query: { customer_id: customerId },
  });
  return rows
    .map((r) => {
      const s = mapInvoiceSummary(r);
      return {
        id: s.id,
        invoiceNo: s.invoiceNo,
        invoiceDate: s.invoiceDate,
        dueDate: s.dueDate,
        total: s.total,
        balance: s.balance,
      };
    })
    .filter((r) => r.balance > 0);
}

interface RawPayment {
  id: number;
  paymentReceiveNo?: string | null;
  customerId: number;
  paymentDate: string;
  amount: number;
  currencyCode?: string | null;
  exchangeRate?: number | string | null;
  /** Slice 3 engine PR (not on main yet): the realized gain or loss of a foreign payment. */
  realizedGainLoss?: unknown;
  unappliedAmount?: number | string | null;
}

/** The first `LIST_LIMIT` payments, or every payment with `all`. */
export async function fetchPaymentRows(all = false): Promise<RawPayment[]> {
  if (all) return (await allPages<RawPayment>('/api/payments-received')).rows;
  const res = await request<{ data: RawPayment[] }>('GET', '/api/payments-received', {
    query: { page: 1, page_size: LIST_LIMIT },
  });
  return res.data ?? [];
}

export async function listPayments(
  opts: { customerId?: string; all?: boolean } = {},
): Promise<PaymentSummary[]> {
  return (await fetchPaymentRows(opts.all))
    .filter((p) => !opts.customerId || String(p.customerId) === opts.customerId)
    .map((p) => ({
      id: String(p.id),
      paymentNo: p.paymentReceiveNo ?? '',
      customerId: String(p.customerId),
      paymentDate: p.paymentDate,
      amount: toCents(p.amount),
      unapplied: toCents(p.unappliedAmount ?? 0),
      ...docFxFields(p),
    }));
}

/** Body for POST /api/payments-received. `amount` is the amount received; any unapplied part stays as credit. */
export function paymentBody(input: PaymentInput): Record<string, unknown> {
  return {
    customerId: Number(input.customerId),
    paymentDate: input.paymentDate,
    amount: centsToNumber(input.amount),
    referenceNo: input.referenceNo || undefined,
    depositAccountId: Number(input.depositAccountId),
    statement: input.memo || undefined,
    entries: input.entries
      .filter((e) => e.amount > 0)
      .map((e) => ({ invoiceId: Number(e.invoiceId), paymentAmount: centsToNumber(e.amount) })),
    // M8-FX: the decimal string, as on transfers. Every route this body goes to (payments-received, its edit,
    // ob/receive-payment and the gain/loss preview) runs the engine's FX request check, which turns it into a
    // number before the DTO. Only a foreign payment has one.
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

export async function savePayment(input: PaymentInput): Promise<{ id: string; paymentNo: string }> {
  const saved = await request<RawPayment>('POST', '/api/payments-received', { body: paymentBody(input) });
  const gainLoss = realizedGainLossFrom(saved.realizedGainLoss);
  return { id: String(saved.id), paymentNo: saved.paymentReceiveNo ?? '', ...(gainLoss ? { gainLoss } : {}) };
}
