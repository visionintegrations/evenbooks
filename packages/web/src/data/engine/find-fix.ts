/**
 * M8 P6 find and fix transactions (design/m8-p6-find-fix.md): the engine's global search (`ob/Search`), and opening,
 * editing and voiding received payments and bill payments. Void is A1's `POST /api/<route>/{id}/void`; posted
 * payments are never hard-deleted.
 */
import { storedRateText } from '@/features/currencies/doc-fx';
import { realizedGainLossFrom, type RealizedGainLoss } from '@/lib/fx';
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import type {
  BillPaymentBillLine,
  BillPaymentDetail,
  BillPaymentInput,
  EngineSearchResult,
  EngineSearchType,
  OpenInvoice,
  PaymentDetail,
  PaymentInput,
} from '../types';
import { request } from './http';
import { listOpenInvoices, mapInvoiceSummary, paymentBody, type RawInvoice } from './invoices';
import { listOpenBills, mapBillSummary, type RawBill } from './purchases';

// --- Search ------------------------------------------------------------------------------------------------------

interface RawSearchResult {
  type: EngineSearchType;
  id: number;
  title: string;
  subtitle?: string | null;
  amount?: number | null;
  date?: string | null;
  matchedOn?: string | null;
}

export function mapSearchResult(r: RawSearchResult): EngineSearchResult {
  return {
    type: r.type,
    id: String(r.id),
    title: r.title ?? '',
    subtitle: r.subtitle ?? '',
    amount: r.amount === null || r.amount === undefined ? null : toCents(r.amount),
    date: r.date ? r.date.slice(0, 10) : null,
    matchedOn: r.matchedOn ?? '',
  };
}

export async function search(q: string, limit = 10): Promise<EngineSearchResult[]> {
  const text = q.trim();
  if (!text) return [];
  const res = await request<{ results?: RawSearchResult[] }>('GET', '/api/search', {
    query: { q: text, limit },
  });
  return (res.results ?? []).map(mapSearchResult);
}

// --- Void status -------------------------------------------------------------------------------------------------

/**
 * Whether A1 has a void record for the document; `null` when the void status can't be read (403, network). Callers
 * fail closed on `null`: the form opens read-only, never editable.
 */
async function isVoided(documentType: 'PaymentReceive' | 'BillPayment', id: string): Promise<boolean | null> {
  try {
    const res = await request<{ data?: { documentId: number }[] }>('GET', '/api/voids', {
      query: { document_type: documentType, ids: id },
    });
    return (res.data ?? []).some((v) => String(v.documentId) === id);
  } catch {
    return null;
  }
}

// --- Received payments -------------------------------------------------------------------------------------------

interface RawPaymentEntry {
  invoiceId: number;
  paymentAmount: number;
  invoice?: RawInvoice | null;
}

export interface RawPaymentDetail {
  id: number;
  paymentReceiveNo?: string | null;
  customerId: number;
  customer?: { displayName?: string } | null;
  paymentDate: string;
  amount: number;
  referenceNo?: string | null;
  depositAccountId: number;
  statement?: string | null;
  exchangeRate?: number | string | null;
  /** fx-3b (engine #135): the payment's currency and its posted realized gain/loss ({ amount, currency_code } | null). */
  currencyCode?: string | null;
  realizedGainLoss?: unknown;
  entries?: RawPaymentEntry[];
}

/** fx-3b: currency and posted gain/loss of a saved payment, only the keys the engine sent. */
function savedFx(r: { currencyCode?: string | null; realizedGainLoss?: unknown }): {
  currency?: string;
  gainLoss?: RealizedGainLoss | null;
} {
  const code = typeof r.currencyCode === 'string' ? r.currencyCode.trim().toUpperCase() : '';
  return {
    ...(code ? { currency: code } : {}),
    ...('realizedGainLoss' in r ? { gainLoss: realizedGainLossFrom(r.realizedGainLoss) } : {}),
  };
}

/** The interceptor adds the fx keys at the top level, also when the payment itself comes wrapped in `data`. */
const unwrap = <T extends object>(raw: T | { data: T }): T =>
  'data' in raw && raw.data && typeof raw.data === 'object'
    ? { ...(raw.data as T), ...withoutData(raw) }
    : (raw as T);
const withoutData = (raw: object) => Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'data'));

/**
 * Grid rows for an opened payment: applied invoices first (open balance = due + this payment's part), then the
 * customer's other open invoices. An applied invoice the engine didn't return is a locked (read-only) row: its real
 * balance is unknown. `voided` null = the void status couldn't be read (see `isVoided`).
 */
export function mapPaymentDetail(
  r: RawPaymentDetail,
  open: OpenInvoice[],
  voidedOrUnknown: boolean | null,
): PaymentDetail {
  const voided = voidedOrUnknown === true;
  const entries = (r.entries ?? []).map((e) => ({
    invoiceId: String(e.invoiceId),
    amount: toCents(e.paymentAmount),
  }));
  const applied: OpenInvoice[] = (r.entries ?? []).map((e) => {
    const inv = e.invoice ? mapInvoiceSummary(e.invoice) : null;
    const amount = toCents(e.paymentAmount);
    return {
      id: String(e.invoiceId),
      invoiceNo: inv?.invoiceNo ?? '',
      invoiceDate: inv?.invoiceDate.slice(0, 10) ?? '',
      dueDate: inv?.dueDate.slice(0, 10) ?? '',
      total: inv?.total ?? amount,
      // A voided payment no longer counts against the invoice, so its part is already in the balance.
      balance: (inv?.balance ?? 0) + (voided ? 0 : amount),
      ...(inv ? {} : { locked: true }),
    };
  });
  const ids = new Set(applied.map((i) => i.id));
  return {
    id: String(r.id),
    paymentNo: r.paymentReceiveNo ?? '',
    customerId: String(r.customerId),
    customerName: r.customer?.displayName ?? '',
    paymentDate: r.paymentDate.slice(0, 10),
    amount: toCents(r.amount),
    referenceNo: r.referenceNo ?? '',
    depositAccountId: String(r.depositAccountId),
    memo: r.statement ?? '',
    entries,
    invoices: [...applied, ...open.filter((i) => !ids.has(i.id))],
    voided,
    ...(voidedOrUnknown === null ? { voidUnknown: true } : {}),
    exchangeRate: storedRateText(r.exchangeRate),
    ...savedFx(r),
  };
}

export async function getPayment(id: string): Promise<PaymentDetail> {
  const raw = await request<RawPaymentDetail | { data: RawPaymentDetail }>(
    'GET',
    '/api/payments-received/{id}',
    {
      path: { id },
    },
  );
  const r = unwrap(raw);
  const [open, voided] = await Promise.all([
    listOpenInvoices(String(r.customerId)),
    isVoided('PaymentReceive', id),
  ]);
  return mapPaymentDetail(r, open, voided);
}

/** PUT with the create body. Entries with 0 are dropped, so un-ticking an invoice takes the payment off it. */
export async function updatePayment(
  id: string,
  input: PaymentInput,
): Promise<{ id: string; paymentNo: string; gainLoss?: RealizedGainLoss }> {
  const saved = await request<{ id?: number; paymentReceiveNo?: string | null; realizedGainLoss?: unknown }>(
    'PUT',
    '/api/payments-received/{id}',
    { path: { id }, body: paymentBody(input) },
  );
  const gainLoss = realizedGainLossFrom(saved?.realizedGainLoss);
  return {
    id: String(saved?.id ?? id),
    paymentNo: saved?.paymentReceiveNo ?? '',
    ...(gainLoss ? { gainLoss } : {}),
  };
}

export async function voidPayment(id: string, reason?: string): Promise<void> {
  await request('POST', '/api/payments-received/{id}/void', {
    path: { id },
    body: reason?.trim() ? { reason: reason.trim() } : {},
  });
}

// --- Bill payments -----------------------------------------------------------------------------------------------

interface RawBillPaymentEntry {
  billId: number;
  paymentAmount: number;
  bill?: RawBill | null;
}

export interface RawBillPaymentDetail {
  id: number;
  paymentNumber?: string | null;
  vendorId: number;
  vendor?: { displayName?: string } | null;
  paymentDate: string;
  paymentAccountId: number;
  statement?: string | null;
  amount: number;
  exchangeRate?: number | string | null;
  currencyCode?: string | null;
  realizedGainLoss?: unknown;
  entries?: RawBillPaymentEntry[];
}

export function mapBillPaymentDetail(
  r: RawBillPaymentDetail,
  open: BillPaymentBillLine[],
  voidedOrUnknown: boolean | null,
): BillPaymentDetail {
  const voided = voidedOrUnknown === true;
  const applied: BillPaymentBillLine[] = (r.entries ?? []).map((e) => {
    const bill = e.bill ? mapBillSummary(e.bill) : null;
    const amount = toCents(e.paymentAmount);
    return {
      id: String(e.billId),
      billNo: bill?.billNo ?? '',
      billDate: bill?.billDate.slice(0, 10) ?? '',
      dueDate: bill?.dueDate.slice(0, 10) ?? '',
      total: bill?.total ?? amount,
      balance: (bill?.balance ?? 0) + (voided ? 0 : amount),
    };
  });
  const ids = new Set(applied.map((b) => b.id));
  return {
    id: String(r.id),
    paymentNo: str(r.paymentNumber) ?? '',
    vendorId: String(r.vendorId),
    vendorName: r.vendor?.displayName ?? '',
    paymentDate: r.paymentDate.slice(0, 10),
    paymentAccountId: String(r.paymentAccountId),
    memo: r.statement ?? '',
    amount: toCents(r.amount),
    entries: (r.entries ?? []).map((e) => ({ billId: String(e.billId), amount: toCents(e.paymentAmount) })),
    bills: [...applied, ...open.filter((b) => !ids.has(b.id))],
    voided,
    ...(voidedOrUnknown === null ? { voidUnknown: true } : {}),
    exchangeRate: storedRateText(r.exchangeRate),
    ...savedFx(r),
  };
}

export async function getBillPayment(id: string): Promise<BillPaymentDetail> {
  const raw = await request<RawBillPaymentDetail | { data: RawBillPaymentDetail }>(
    'GET',
    '/api/bill-payments/{billPaymentId}',
    { path: { billPaymentId: id } },
  );
  const r = unwrap(raw);
  const [bills, voided] = await Promise.all([listOpenBills(), isVoided('BillPayment', id)]);
  const open = bills
    .filter((b) => b.vendorId === String(r.vendorId))
    .map((b) => ({
      id: b.id,
      billNo: b.billNo,
      billDate: b.billDate.slice(0, 10),
      dueDate: b.dueDate.slice(0, 10),
      total: b.total,
      balance: b.balance,
    }));
  return mapBillPaymentDetail(r, open, voided);
}

/** Body for PUT /api/bill-payments/{id}: `amount` = the sum of the entries (bill payments keep no credit). */
export function billPaymentEditBody(input: BillPaymentInput): Record<string, unknown> {
  const entries = input.entries.filter((e) => e.amount > 0);
  return {
    vendorId: Number(input.vendorId),
    paymentAccountId: Number(input.paymentAccountId),
    paymentDate: input.paymentDate,
    paymentNumber: input.paymentNo.trim() || undefined,
    statement: input.memo.trim() || undefined,
    amount: centsToNumber(entries.reduce((s, e) => s + e.amount, 0)),
    entries: entries.map((e) => ({ billId: Number(e.billId), paymentAmount: centsToNumber(e.amount) })),
    // fx-3b: a foreign vendor's payment carries its rate as the decimal string (the engine's FX request check
    // turns it into a number before the DTO); home: no key, as before.
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

export async function updateBillPayment(
  id: string,
  input: BillPaymentInput,
): Promise<{ id: string; gainLoss?: RealizedGainLoss }> {
  const saved = await request<{ realizedGainLoss?: unknown } | undefined>(
    'PUT',
    '/api/bill-payments/{billPaymentId}',
    {
      path: { billPaymentId: id },
      body: billPaymentEditBody(input),
    },
  );
  const gainLoss = realizedGainLossFrom(saved?.realizedGainLoss);
  return { id, ...(gainLoss ? { gainLoss } : {}) };
}

export async function voidBillPayment(id: string, reason?: string): Promise<void> {
  await request('POST', '/api/bill-payments/{id}/void', {
    path: { id },
    body: reason?.trim() ? { reason: reason.trim() } : {},
  });
}

export const findFixEngine = {
  search,
  payment: getPayment,
  updatePayment,
  voidPayment,
  billPayment: getBillPayment,
  updateBillPayment,
  voidBillPayment,
};
