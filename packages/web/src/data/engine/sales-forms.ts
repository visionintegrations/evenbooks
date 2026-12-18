/**
 * Engine calls for P4c (design/p4-credits-paid-at-sale.md): sales receipts (`/api/sale-receipts`, A1 void,
 * payment method in `ob/payment-details`), refund receipts (`/api/ob/refund-receipts`) and credit memo rows
 * (`/api/credit-notes`). Responses arrive camelised; money goes through `toCents`. Posting calls send the Save
 * click's `Idempotency-Key`.
 */
import { docFxFields, storedRateText } from '@/features/currencies/doc-fx';
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import { lineAmount } from '@/lib/money';
import type {
  CreditApplication,
  CreditMemo,
  CreditMemoInput,
  CreditMemoSummary,
  CreditRefund,
  CreditRefundInput,
  OpenCredit,
  ReceivePaymentWithCreditsInput,
  PaymentMethod,
  RefundReceipt,
  RefundReceiptInput,
  RefundReceiptSummary,
  RefundReceiptTextEdit,
  SalesDocInput,
  SalesFormLine,
  SalesFormsSource,
  SalesReceipt,
  SalesReceiptInput,
  SalesReceiptSummary,
} from '../sales-forms';
import { LIST_LIMIT, type Dimensions } from '../types';
import { dimensions, tagsFrom, trackingFor, type RawTag } from './dimensions';
import { allPages } from './paging';
import { request } from './http';
import { paymentBody } from './invoices';

type Id = number | string;
const day = (v: unknown) => String(v ?? '').slice(0, 10);
const idOrNull = (v: Id | null | undefined) => (v === null || v === undefined || v === '' ? null : String(v));
const METHODS: PaymentMethod[] = ['cash', 'check', 'credit_card', 'debit_card', 'bank_transfer', 'other'];
const method = (v: unknown): PaymentMethod | null =>
  METHODS.includes(v as PaymentMethod) ? (v as PaymentMethod) : null;
const idemHeaders = (key: string) => ({ 'Idempotency-Key': key });

// --- Wire shapes -------------------------------------------------------------------------------------------------

export interface RawEntry {
  itemId: Id;
  description?: string | null;
  quantity: number | string;
  rate: number | string;
  amount?: number | string | null;
  taxRateId?: Id | null;
  trackingCategories?: RawTag[] | null;
}

interface RawDiscount {
  discount?: number | string | null;
  discountType?: string | null;
}

export interface RawSaleReceipt extends RawDiscount {
  id: Id;
  receiptNumber?: string | null;
  receiptDate: string;
  customerId: Id;
  customer?: { displayName?: string | null } | null;
  depositAccountId: Id;
  referenceNo?: string | null;
  receiptMessage?: string | null;
  statement?: string | null;
  total?: number | string | null;
  amount?: number | string | null;
  exchangeRate?: number | string | null;
  currencyCode?: string | null;
  entries?: RawEntry[];
}

export interface RawRefundReceipt extends RawDiscount {
  id: Id;
  refundReceiptNumber?: string | null;
  creditNoteId?: Id | null;
  customerId: Id;
  customerName?: string | null;
  refundAccountId: Id;
  date: string;
  amount: number | string;
  total?: number | string | null;
  note?: string | null;
  termsConditions?: string | null;
  paymentMethod?: string | null;
  checkNumber?: string | null;
  voided?: boolean;
  entries?: RawEntry[];
}

export interface RawCreditNote extends RawDiscount {
  id: Id;
  creditNoteNumber?: string | null;
  creditNoteDate: string;
  customerId: Id;
  customer?: { displayName?: string | null } | null;
  total?: number | string | null;
  amount?: number | string | null;
  creditsRemaining?: number | string | null;
  note?: string | null;
  termsConditions?: string | null;
  exchangeRate?: number | string | null;
  currencyCode?: string | null;
  entries?: RawEntry[];
}

export interface RawAppliedInvoice {
  id: Id;
  invoiceId: Id;
  invoiceNumber?: string | null;
  amount: number | string;
}

export interface RawCreditRefund {
  id: Id;
  date: string;
  amount: number | string;
  referenceNo?: string | null;
  fromAccountId: Id;
  fromAccount?: { name?: string | null } | null;
}

export interface RawCustomerCredit {
  paymentReceivedId: Id;
  paymentReceiveNo?: string | null;
  paymentDate: string;
  amount: number | string;
  unapplied: number | string;
}

// --- Mappers -----------------------------------------------------------------------------------------------------

const discountOf = (r: RawDiscount): SalesDocInput['discount'] =>
  Number(r.discount) > 0
    ? { kind: r.discountType === 'amount' ? 'value' : 'percent', value: Number(r.discount) }
    : null;

/** The engine's line amount, else qty × rate in cents (no float dollar product). */
export function entryAmount(e: Pick<RawEntry, 'amount' | 'quantity' | 'rate'>) {
  if (e.amount !== null && e.amount !== undefined && e.amount !== '') return toCents(e.amount);
  return lineAmount(Number(e.quantity), Number((Number(e.rate) * 100).toFixed(6)));
}

function linesOf(dims: Dimensions, entries: RawEntry[] = []) {
  const tags = entries.map((e) => tagsFrom(dims, e.trackingCategories));
  const lines: SalesFormLine[] = entries.map((e) => ({
    productId: String(e.itemId),
    description: str(e.description) ?? '',
    qty: Number(e.quantity),
    rate: Number(e.rate),
    taxRateId: idOrNull(e.taxRateId),
    amount: entryAmount(e),
  }));
  return {
    lines,
    classId: tags.find((t) => t.classId)?.classId ?? null,
    locationId: tags.find((t) => t.locationId)?.locationId ?? null,
  };
}

export function mapSalesReceipt(
  r: RawSaleReceipt,
  dims: Dimensions,
  details: { paymentMethod: PaymentMethod | null },
  voided: boolean,
): SalesReceipt {
  return {
    id: String(r.id),
    customerId: String(r.customerId),
    customerName: str(r.customer?.displayName) ?? '',
    date: day(r.receiptDate),
    number: str(r.receiptNumber) ?? '',
    ...linesOf(dims, r.entries),
    discount: discountOf(r),
    message: str(r.receiptMessage) ?? '',
    memo: str(r.statement) ?? '',
    paymentMethod: details.paymentMethod,
    total: toCents(r.total ?? r.amount),
    voided,
    depositAccountId: String(r.depositAccountId),
    referenceNo: str(r.referenceNo) ?? '',
    exchangeRate: storedRateText(r.exchangeRate),
  };
}

export function mapRefundReceipt(r: RawRefundReceipt, dims: Dimensions): RefundReceipt {
  return {
    id: String(r.id),
    customerId: String(r.customerId),
    customerName: str(r.customerName) ?? '',
    date: day(r.date),
    number: str(r.refundReceiptNumber) ?? '',
    ...linesOf(dims, r.entries),
    discount: discountOf(r),
    message: str(r.note) ?? '',
    memo: str(r.termsConditions) ?? '',
    paymentMethod: method(r.paymentMethod),
    total: toCents(r.total ?? r.amount),
    voided: Boolean(r.voided),
    refundAccountId: String(r.refundAccountId),
    checkNumber: str(r.checkNumber) ?? '',
  };
}

export function mapSalesReceiptSummary(r: RawSaleReceipt, voided: boolean): SalesReceiptSummary {
  return {
    id: String(r.id),
    number: str(r.receiptNumber) ?? '',
    date: day(r.receiptDate),
    customerId: String(r.customerId),
    customerName: str(r.customer?.displayName) ?? '',
    total: voided ? 0 : toCents(r.total ?? r.amount),
    voided,
    ...docFxFields(r),
  };
}

export function mapRefundReceiptSummary(r: RawRefundReceipt): RefundReceiptSummary {
  return {
    id: String(r.id),
    number: str(r.refundReceiptNumber) ?? '',
    date: day(r.date),
    customerId: String(r.customerId),
    customerName: str(r.customerName) ?? '',
    total: toCents(r.amount),
    voided: Boolean(r.voided),
  };
}

export function mapCreditMemoSummary(r: RawCreditNote, voided: boolean): CreditMemoSummary {
  return {
    id: String(r.id),
    number: str(r.creditNoteNumber) ?? '',
    date: day(r.creditNoteDate),
    customerId: String(r.customerId),
    customerName: str(r.customer?.displayName) ?? '',
    total: voided ? 0 : toCents(r.total ?? r.amount),
    remaining: voided ? 0 : toCents(r.creditsRemaining ?? 0),
    voided,
    ...docFxFields(r),
  };
}

export function mapCreditMemo(r: RawCreditNote, dims: Dimensions, voided: boolean): CreditMemo {
  return {
    id: String(r.id),
    customerId: String(r.customerId),
    customerName: str(r.customer?.displayName) ?? '',
    date: day(r.creditNoteDate),
    number: str(r.creditNoteNumber) ?? '',
    ...linesOf(dims, r.entries),
    discount: discountOf(r),
    message: str(r.note) ?? '',
    memo: str(r.termsConditions) ?? '',
    paymentMethod: null,
    total: toCents(r.total ?? r.amount),
    remaining: voided ? 0 : toCents(r.creditsRemaining ?? 0),
    voided,
    exchangeRate: storedRateText(r.exchangeRate),
  };
}

export const mapCreditApplication = (r: RawAppliedInvoice): CreditApplication => ({
  id: String(r.id),
  invoiceId: String(r.invoiceId),
  invoiceNo: str(r.invoiceNumber) ?? '',
  amount: toCents(r.amount),
});

export const mapCreditRefund = (r: RawCreditRefund, voided: boolean): CreditRefund => ({
  id: String(r.id),
  date: day(r.date),
  accountId: String(r.fromAccountId),
  accountName: str(r.fromAccount?.name) ?? '',
  referenceNo: str(r.referenceNo) ?? '',
  amount: toCents(r.amount),
  voided,
});

/** Open credits oldest first: credit memos with credit left, then by date (A5 payments carry their own). */
export function openCredits(memos: CreditMemoSummary[], payments: RawCustomerCredit[]): OpenCredit[] {
  const out: OpenCredit[] = [
    ...memos
      .filter((m) => !m.voided && m.remaining > 0)
      .map((m) => ({
        kind: 'credit-memo' as const,
        id: m.id,
        number: m.number,
        date: m.date,
        total: m.total,
        remaining: m.remaining,
      })),
    ...payments
      .filter((p) => toCents(p.unapplied) > 0)
      .map((p) => ({
        kind: 'payment' as const,
        id: String(p.paymentReceivedId),
        number: str(p.paymentReceiveNo) ?? '',
        date: day(p.paymentDate),
        total: toCents(p.amount),
        remaining: toCents(p.unapplied),
      })),
  ];
  return out.sort(
    (a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );
}

// --- Bodies ------------------------------------------------------------------------------------------------------

/** Lines, discount and Class/Location tags shared by both receipts (wire is camelCase-tolerant). */
export function docBody(input: SalesDocInput, dims: Dimensions): Record<string, unknown> {
  const trackingCategories = trackingFor(dims, input.classId, input.locationId);
  return {
    customerId: Number(input.customerId),
    entries: input.lines.map((l, i) => ({
      index: i + 1,
      itemId: Number(l.productId),
      description: l.description,
      quantity: l.qty,
      rate: l.rate,
      ...(l.taxRateId ? { taxRateId: Number(l.taxRateId) } : {}),
      ...(trackingCategories ? { trackingCategories } : {}),
    })),
    ...(input.discount && input.discount.value > 0
      ? {
          discount: input.discount.value,
          discountType: input.discount.kind === 'percent' ? 'percentage' : 'amount',
        }
      : { discount: 0 }),
  };
}

export function salesReceiptBody(input: SalesReceiptInput, dims: Dimensions): Record<string, unknown> {
  return {
    ...docBody(input, dims),
    receiptDate: input.date,
    ...(input.number.trim() ? { receiptNumber: input.number.trim() } : {}),
    depositAccountId: Number(input.depositAccountId),
    referenceNo: input.referenceNo.trim() || undefined,
    receiptMessage: input.message.trim() || undefined,
    statement: input.memo.trim() || undefined,
    // D8: the web never saves a draft.
    closed: true,
    // M8-FX slice 3: only a foreign document carries a rate (decimal string; the FX request check converts it).
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

export function refundReceiptBody(input: RefundReceiptInput, dims: Dimensions): Record<string, unknown> {
  return {
    ...docBody(input, dims),
    creditNoteDate: input.date,
    ...(input.number.trim() ? { creditNoteNumber: input.number.trim() } : {}),
    refundAccountId: Number(input.refundAccountId),
    note: input.message.trim() || undefined,
    termsConditions: input.memo.trim() || undefined,
    paymentMethod: input.paymentMethod ?? undefined,
    checkNumber: input.checkNumber.trim() || undefined,
    open: true,
  };
}

export function creditMemoBody(input: CreditMemoInput, dims: Dimensions): Record<string, unknown> {
  return {
    ...docBody(input, dims),
    creditNoteDate: input.date,
    ...(input.number.trim() ? { creditNoteNumber: input.number.trim() } : {}),
    note: input.message.trim() || undefined,
    termsConditions: input.memo.trim() || undefined,
    // D8: the web never saves a draft.
    open: true,
    // M8-FX slice 3: only a foreign document carries a rate (decimal string; the FX request check converts it).
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

export function creditRefundBody(input: CreditRefundInput): Record<string, unknown> {
  return {
    fromAccountId: Number(input.accountId),
    date: input.date,
    amount: centsToNumber(input.amount),
    referenceNo: input.referenceNo.trim() || undefined,
    description: input.description.trim() || undefined,
  };
}

const invoiceEntries = (entries: { invoiceId: string; amount: number }[]) =>
  entries
    .filter((e) => e.amount > 0)
    .map((e) => ({ invoiceId: Number(e.invoiceId), amount: centsToNumber(e.amount) }));

/** Body of POST /api/ob/receive-payment (D5): credit memos and unapplied payments, then the payment. */
export function receivePaymentBody(input: ReceivePaymentWithCreditsInput): Record<string, unknown> {
  const used = input.credits.filter((c) => c.entries.some((e) => e.amount > 0));
  return {
    customerId: Number(input.customerId),
    payment: input.payment ? paymentBody(input.payment) : null,
    creditMemos: used
      .filter((c) => c.kind === 'credit-memo')
      .map((c) => ({ creditNoteId: Number(c.creditId), entries: invoiceEntries(c.entries) })),
    unappliedPayments: used
      .filter((c) => c.kind === 'payment')
      .map((c) => ({ paymentReceivedId: Number(c.creditId), entries: invoiceEntries(c.entries) })),
  };
}

export function refundReceiptEditBody(edit: RefundReceiptTextEdit): Record<string, unknown> {
  return {
    note: edit.message.trim() || null,
    termsConditions: edit.memo.trim() || null,
    paymentMethod: edit.paymentMethod,
    checkNumber: edit.checkNumber.trim() || null,
    // The refund's reference no. carries the check no. (D2).
    referenceNo: edit.checkNumber.trim() || null,
  };
}

// --- Calls -------------------------------------------------------------------------------------------------------

/**
 * Ids of voided documents of one A1 type (all of them when `ids` is left out). A failure is thrown, not read as
 * "none voided": the caller's query fails, so a voided document never shows as live (or offers Void).
 */
async function voidedIds(documentType: string, ids?: string[]): Promise<Set<string>> {
  const res = await request<{ data?: { documentId: Id }[] }>('GET', '/api/voids', {
    query: { document_type: documentType, ids: ids?.join(',') },
  });
  return new Set((res.data ?? []).map((v) => String(v.documentId)));
}

async function paymentDetails(type: 'sale_receipt', id: string) {
  try {
    const res = await request<{ paymentMethod?: string | null }>(
      'GET',
      '/api/ob/payment-details/{type}/{id}',
      { path: { type, id } },
    );
    return { paymentMethod: method(res?.paymentMethod) };
  } catch {
    return { paymentMethod: null };
  }
}

/**
 * `justCreated` skips the void lookup: a receipt read back right after its POST cannot be voided yet, and a failed
 * lookup must not fail a save that already posted (a retry would post a duplicate under a new idempotency key).
 */
async function getSalesReceipt(id: string, justCreated = false): Promise<SalesReceipt> {
  const [raw, dims, details, voided] = await Promise.all([
    request<RawSaleReceipt & { data?: RawSaleReceipt }>('GET', '/api/sale-receipts/{id}', { path: { id } }),
    dimensions(),
    paymentDetails('sale_receipt', id),
    justCreated ? Promise.resolve(new Set<string>()) : voidedIds('SaleReceipt', [id]),
  ]);
  return mapSalesReceipt(raw.data ?? raw, dims, details, voided.has(id));
}

async function getRefundReceipt(id: string): Promise<RefundReceipt> {
  const [raw, dims] = await Promise.all([
    request<RawRefundReceipt>('GET', '/api/ob/refund-receipts/{id}', { path: { id } }),
    dimensions(),
  ]);
  return mapRefundReceipt(raw, dims);
}

async function listRefundReceipts(customerId?: string, includeVoided = true) {
  const res = await request<{ data?: RawRefundReceipt[] }>('GET', '/api/ob/refund-receipts', {
    query: { customer_id: customerId, include_voided: includeVoided },
  });
  return res.data ?? [];
}

export const engineSalesForms: SalesFormsSource = {
  // The engine list filters by customer only through dynamic filter roles (a join on contacts), so the first
  // LIST_LIMIT rows are filtered here; ListLimitNotice ('salesReceipts', 'creditMemos') says when more exist.
  async salesReceipts(opts = {}) {
    const [res, voided] = await Promise.all([
      request<{ data?: RawSaleReceipt[] }>('GET', '/api/sale-receipts', {
        query: { page: 1, page_size: LIST_LIMIT, column_sort_by: 'receipt_date', sort_order: 'desc' },
      }),
      voidedIds('SaleReceipt'),
    ]);
    return (res.data ?? [])
      .filter((r) => !opts.customerId || String(r.customerId) === opts.customerId)
      .map((r) => mapSalesReceiptSummary(r, voided.has(String(r.id))));
  },
  salesReceipt: (id) => getSalesReceipt(id),
  async createSalesReceipt(input, idempotencyKey) {
    const dims = await dimensions();
    const saved = await request<Partial<RawSaleReceipt> & { data?: Partial<RawSaleReceipt> }>(
      'POST',
      '/api/sale-receipts',
      { body: salesReceiptBody(input, dims), headers: idemHeaders(idempotencyKey) },
    );
    const posted = { ...saved.data, ...saved };
    const id = String(posted.id ?? '');
    let paymentDetailsSaved = true;
    if (input.paymentMethod) {
      try {
        await request('PUT', '/api/ob/payment-details/{type}/{id}', {
          path: { type: 'sale_receipt', id },
          body: { paymentMethod: input.paymentMethod },
        });
      } catch {
        paymentDetailsSaved = false;
      }
    }
    let receipt: SalesReceipt;
    try {
      receipt = await getSalesReceipt(id, true);
    } catch {
      // The receipt posted: a failed read-back must not fail the save (a retry would post a duplicate).
      receipt = mapSalesReceipt(
        {
          receiptDate: input.date,
          customerId: input.customerId,
          depositAccountId: input.depositAccountId,
          receiptNumber: input.number.trim() || null,
          referenceNo: input.referenceNo,
          ...posted,
          id,
        },
        dims,
        { paymentMethod: paymentDetailsSaved ? input.paymentMethod : null },
        false,
      );
    }
    return { receipt, paymentDetailsSaved };
  },
  async voidSalesReceipt(id, reason) {
    await request('POST', '/api/sale-receipts/{id}/void', {
      path: { id },
      body: reason.trim() ? { reason: reason.trim() } : {},
    });
  },
  async refundReceipts(opts = {}) {
    return (await listRefundReceipts(opts.customerId)).map(mapRefundReceiptSummary);
  },
  refundReceipt: getRefundReceipt,
  async createRefundReceipt(input, idempotencyKey) {
    const dims = await dimensions();
    const saved = await request<RawRefundReceipt>('POST', '/api/ob/refund-receipts', {
      body: refundReceiptBody(input, dims),
      headers: idemHeaders(idempotencyKey),
    });
    return mapRefundReceipt(saved, dims);
  },
  async editRefundReceipt(id, edit) {
    const [saved, dims] = await Promise.all([
      request<RawRefundReceipt>('PATCH', '/api/ob/refund-receipts/{id}', {
        path: { id },
        body: refundReceiptEditBody(edit),
      }),
      dimensions(),
    ]);
    return mapRefundReceipt(saved, dims);
  },
  async voidRefundReceipt(id, reason) {
    await request('POST', '/api/ob/refund-receipts/{id}/void', {
      path: { id },
      body: reason.trim() ? { reason: reason.trim() } : {},
    });
  },
  creditMemos: (opts = {}) => listCreditMemos(opts.customerId, opts.all),
  async creditMemo(id) {
    const [raw, dims, voided] = await Promise.all([
      request<RawCreditNote & { data?: RawCreditNote }>('GET', '/api/credit-notes/{id}', { path: { id } }),
      dimensions(),
      voidedIds('CreditNote', [id]),
    ]);
    return mapCreditMemo(raw.data ?? raw, dims, voided.has(id));
  },
  async createCreditMemo(input, idempotencyKey) {
    const dims = await dimensions();
    const saved = await request<Partial<RawCreditNote> & { data?: Partial<RawCreditNote> }>(
      'POST',
      '/api/credit-notes',
      { body: creditMemoBody(input, dims), headers: idemHeaders(idempotencyKey) },
    );
    const posted = { ...saved.data, ...saved };
    const id = String(posted.id ?? '');
    // A just-created credit memo cannot be voided: no void lookup. The memo posted, so a failed read-back must
    // not fail the save either (a retry would post a duplicate): fall back to what the POST returned.
    try {
      const raw = await request<RawCreditNote & { data?: RawCreditNote }>('GET', '/api/credit-notes/{id}', {
        path: { id },
      });
      return mapCreditMemo(raw.data ?? raw, dims, false);
    } catch {
      return mapCreditMemo(
        {
          creditNoteDate: input.date,
          customerId: input.customerId,
          creditNoteNumber: input.number.trim() || null,
          ...posted,
          id,
        },
        dims,
        false,
      );
    }
  },
  async voidCreditMemo(id, reason) {
    await request('POST', '/api/credit-notes/{id}/void', {
      path: { id },
      body: reason.trim() ? { reason: reason.trim() } : {},
    });
  },
  async creditMemoActivity(id) {
    const [applied, refunds] = await Promise.all([
      request<RawAppliedInvoice[] | { data?: RawAppliedInvoice[] }>(
        'GET',
        '/api/credit-notes/{creditNoteId}/applied-invoices',
        { path: { creditNoteId: id } },
      ),
      request<RawCreditRefund[] | { data?: RawCreditRefund[] }>(
        'GET',
        '/api/credit-notes/{creditNoteId}/refunds',
        {
          path: { creditNoteId: id },
        },
      ),
    ]);
    const list = <T>(r: T[] | { data?: T[] }) => (Array.isArray(r) ? r : (r.data ?? []));
    const refundRows = list(refunds);
    const voided = refundRows.length
      ? await voidedIds(
          'RefundCreditNote',
          refundRows.map((r) => String(r.id)),
        )
      : new Set<string>();
    return {
      applied: list(applied).map(mapCreditApplication),
      refunds: refundRows.map((r) => mapCreditRefund(r, voided.has(String(r.id)))),
    };
  },
  async applyCreditMemo(id, entries, idempotencyKey) {
    await request('POST', '/api/credit-notes/{creditNoteId}/apply-invoices', {
      path: { creditNoteId: id },
      body: { entries: invoiceEntries(entries) },
      headers: idemHeaders(idempotencyKey),
    });
  },
  async removeCreditApplication(applicationId) {
    await request('DELETE', '/api/credit-notes/applied-invoices/{applyCreditToInvoicesId}', {
      path: { applyCreditToInvoicesId: applicationId },
    });
  },
  async refundCreditMemo(id, input, idempotencyKey) {
    await request('POST', '/api/credit-notes/{creditNoteId}/refunds', {
      path: { creditNoteId: id },
      body: creditRefundBody(input),
      headers: idemHeaders(idempotencyKey),
    });
  },
  async voidCreditRefund(refundId, reason) {
    await request('POST', '/api/credit-notes/refunds/{id}/void', {
      path: { id: refundId },
      body: reason.trim() ? { reason: reason.trim() } : {},
    });
  },
  async customerCredits(customerId) {
    const [memos, payments] = await Promise.all([
      listCreditMemos(customerId),
      request<{ credits?: RawCustomerCredit[] }>('GET', '/api/ob/customers/{id}/credits', {
        path: { id: customerId },
      }),
    ]);
    return openCredits(memos, payments.credits ?? []);
  },
  async receivePaymentWithCredits(input, idempotencyKey) {
    const res = await request<{ paymentReceivedId?: Id | null }>('POST', '/api/ob/receive-payment', {
      body: receivePaymentBody(input),
      headers: idemHeaders(idempotencyKey),
    });
    return { paymentId: idOrNull(res.paymentReceivedId) };
  },
};

async function listCreditMemos(customerId?: string, all = false): Promise<CreditMemoSummary[]> {
  const opts = { customerId };
  const query = { column_sort_by: 'credit_date', sort_order: 'desc' };
  const [res, owned, voided] = await Promise.all([
    all
      ? allPages<RawCreditNote>('/api/credit-notes', query, { rowsKey: 'creditNotes' }).then((r) => ({
          creditNotes: r.rows,
          data: undefined,
        }))
      : request<{ creditNotes?: RawCreditNote[]; data?: RawCreditNote[] }>('GET', '/api/credit-notes', {
          query: { page: 1, page_size: LIST_LIMIT, ...query },
        }),
    // Every refund receipt, voided too: its credit memo is shown as the refund receipt (D2).
    // A failure fails the list: otherwise each refund receipt's credit memo would show as a second row.
    listRefundReceipts(opts.customerId),
    voidedIds('CreditNote'),
  ]);
  const ownedIds = new Set(owned.map((r) => String(r.creditNoteId ?? '')));
  return (res.creditNotes ?? res.data ?? [])
    .filter((r) => !opts.customerId || String(r.customerId) === opts.customerId)
    .filter((r) => !ownedIds.has(String(r.id)))
    .map((r) => mapCreditMemoSummary(r, voided.has(String(r.id))));
}
