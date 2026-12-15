/**
 * Engine calls for P4d vendor credits (design/p4-credits-paid-at-sale.md): `/api/vendor-credits` (create posted,
 * A1 void), applications to bills, refunds (A1 void) and the list rows. Responses arrive camelised; money goes
 * through `toCents` / `centsToNumber`. Lines use the bill's wire shape (category lines carry `costAccountId`).
 */
import { docFxFields, storedRateText } from '@/features/currencies/doc-fx';
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import type {
  VendorCredit,
  VendorCreditApplication,
  VendorCreditInput,
  VendorCreditRefund,
  VendorCreditRefundInput,
  VendorCreditsSource,
  VendorCreditSummary,
} from '../vendor-credits';
import { LIST_LIMIT, type Dimensions } from '../types';
import { dimensions } from './dimensions';
import { request } from './http';
import { billBody, mapBillDetail, type RawBill } from './purchases';

type Id = number | string;
const day = (v: unknown) => String(v ?? '').slice(0, 10);

export interface RawVendorCredit {
  id: Id;
  vendorCreditNumber?: string | null;
  referenceNo?: string | null;
  vendorCreditDate: string;
  vendorId: Id;
  vendor?: { displayName?: string | null } | null;
  note?: string | null;
  total?: number | string | null;
  amount?: number | string | null;
  creditsRemaining?: number | string | null;
  exchangeRate?: number | string | null;
  currencyCode?: string | null;
  entries?: RawBill['entries'];
}

export interface RawAppliedBill {
  id: Id;
  billId: Id;
  amount: number | string;
  billNumber?: string | null;
}

export interface RawVendorCreditRefund {
  id: Id;
  date: string;
  amount: number | string;
  depositAccountId: Id;
  referenceNo?: string | null;
}

export function mapVendorCreditSummary(r: RawVendorCredit, voided: boolean): VendorCreditSummary {
  return {
    id: String(r.id),
    number: str(r.vendorCreditNumber) ?? '',
    refNo: str(r.referenceNo) ?? '',
    date: day(r.vendorCreditDate),
    vendorId: String(r.vendorId),
    vendorName: str(r.vendor?.displayName) ?? '',
    total: voided ? 0 : toCents(r.total ?? r.amount),
    remaining: voided ? 0 : toCents(r.creditsRemaining ?? 0),
    voided,
    ...docFxFields(r),
  };
}

/** The lines are read like a bill's: description-only lines with a cost account are Category details. */
export function mapVendorCredit(r: RawVendorCredit, dims: Dimensions, voided: boolean): VendorCredit {
  const asBill = mapBillDetail(
    {
      id: Number(r.id),
      vendorId: Number(r.vendorId),
      billDate: day(r.vendorCreditDate),
      entries: r.entries ?? [],
    },
    dims,
  );
  return {
    ...mapVendorCreditSummary(r, voided),
    memo: str(r.note) ?? '',
    locationId: asBill.locationId ?? null,
    categoryLines: asBill.categoryLines,
    itemLines: asBill.itemLines,
    exchangeRate: storedRateText(r.exchangeRate),
  };
}

export function mapApplication(r: RawAppliedBill): VendorCreditApplication {
  return {
    id: String(r.id),
    billId: String(r.billId),
    billNo: str(r.billNumber) ?? '',
    amount: toCents(r.amount),
  };
}

export function mapRefund(r: RawVendorCreditRefund, voided: boolean): VendorCreditRefund {
  return {
    id: String(r.id),
    date: day(r.date),
    amount: toCents(r.amount),
    accountId: String(r.depositAccountId),
    referenceNo: str(r.referenceNo) ?? '',
    voided,
  };
}

/** Body for POST /api/vendor-credits: the bill's line shape, posted at once (D8). */
export function vendorCreditBody(input: VendorCreditInput, dims: Dimensions): Record<string, unknown> {
  const { entries } = billBody(
    {
      vendorId: input.vendorId,
      billDate: input.date,
      dueDate: input.date,
      billNo: '',
      memo: input.memo,
      locationId: input.locationId,
      categoryLines: input.categoryLines,
      itemLines: input.itemLines,
    },
    dims,
  );
  return {
    vendorId: Number(input.vendorId),
    vendorCreditDate: input.date,
    referenceNo: input.refNo.trim() || undefined,
    note: input.memo.trim() || undefined,
    entries,
    // D8: the web never saves a draft.
    open: true,
    // M8-FX slice 3: only a foreign credit carries a rate (decimal string; the FX request check converts it).
    ...(input.exchangeRate ? { exchangeRate: input.exchangeRate } : {}),
  };
}

export function refundBody(input: VendorCreditRefundInput): Record<string, unknown> {
  return {
    depositAccountId: Number(input.accountId),
    date: input.date,
    amount: centsToNumber(input.amount),
    description: input.description.trim() || undefined,
  };
}

/** Ids of voided documents of one A1 type. A failure is thrown, so a voided document never shows as live. */
async function voidedIds(documentType: string, ids?: string[]): Promise<Set<string>> {
  const res = await request<{ data?: { documentId: Id }[] }>('GET', '/api/voids', {
    query: { document_type: documentType, ids: ids?.join(',') },
  });
  return new Set((res.data ?? []).map((v) => String(v.documentId)));
}

const reasonBody = (reason: string) => (reason.trim() ? { reason: reason.trim() } : {});

export const engineVendorCredits: VendorCreditsSource = {
  // The engine list filters by vendor only through dynamic filter roles, so the first LIST_LIMIT rows are
  // filtered here.
  async vendorCredits(opts = {}) {
    const [res, voided] = await Promise.all([
      request<{ data?: RawVendorCredit[]; vendorCredits?: RawVendorCredit[] }>('GET', '/api/vendor-credits', {
        query: { page: 1, page_size: LIST_LIMIT, column_sort_by: 'credit_date', sort_order: 'desc' },
      }),
      voidedIds('VendorCredit'),
    ]);
    return (res.data ?? res.vendorCredits ?? [])
      .filter((r) => !opts.vendorId || String(r.vendorId) === opts.vendorId)
      .map((r) => mapVendorCreditSummary(r, voided.has(String(r.id))));
  },
  async vendorCredit(id) {
    const [raw, dims, voided] = await Promise.all([
      request<RawVendorCredit & { data?: RawVendorCredit }>('GET', '/api/vendor-credits/{id}', {
        path: { id },
      }),
      dimensions(),
      voidedIds('VendorCredit', [id]),
    ]);
    return mapVendorCredit(raw.data ?? raw, dims, voided.has(id));
  },
  async createVendorCredit(input, idempotencyKey) {
    const dims = await dimensions();
    const saved = await request<{ id?: Id; vendorCreditNumber?: string | null; data?: { id?: Id } }>(
      'POST',
      '/api/vendor-credits',
      { body: vendorCreditBody(input, dims), headers: { 'Idempotency-Key': idempotencyKey } },
    );
    return { id: String(saved.id ?? saved.data?.id ?? ''), number: str(saved.vendorCreditNumber) ?? '' };
  },
  async voidVendorCredit(id, reason) {
    await request('POST', '/api/vendor-credits/{id}/void', { path: { id }, body: reasonBody(reason) });
  },
  async applications(id) {
    const res = await request<RawAppliedBill[] | { data?: RawAppliedBill[] }>(
      'GET',
      '/api/vendor-credits/{vendorCreditId}/applied-bills',
      { path: { vendorCreditId: id } },
    );
    const rows = Array.isArray(res) ? res : (res.data ?? []);
    // The engine's applied-bills transformer reads `bill.billNo` (the model field is `billNumber`), so the bill
    // number arrives empty; read it from the bill itself. A failed lookup only leaves the number blank.
    const missing = [...new Set(rows.filter((r) => !str(r.billNumber)).map((r) => String(r.billId)))];
    const numbers = new Map(
      await Promise.all(
        missing.map(async (billId) => {
          try {
            const b = await request<{ billNumber?: string | null; bill?: { billNumber?: string | null } }>(
              'GET',
              '/api/bills/{id}',
              { path: { id: billId } },
            );
            return [billId, str(b.billNumber ?? b.bill?.billNumber) ?? ''] as const;
          } catch {
            return [billId, ''] as const;
          }
        }),
      ),
    );
    return rows.map((r) =>
      mapApplication(str(r.billNumber) ? r : { ...r, billNumber: numbers.get(String(r.billId)) ?? '' }),
    );
  },
  async applyToBills(id, entries, idempotencyKey) {
    await request('POST', '/api/vendor-credits/{vendorCreditId}/apply-to-bills', {
      path: { vendorCreditId: id },
      headers: { 'Idempotency-Key': idempotencyKey },
      body: {
        entries: entries
          .filter((e) => e.amount > 0)
          .map((e) => ({ billId: Number(e.billId), amount: centsToNumber(e.amount) })),
      },
    });
  },
  async removeApplication(applicationId) {
    await request('DELETE', '/api/vendor-credits/applied-bills/{vendorCreditAppliedBillId}', {
      path: { vendorCreditAppliedBillId: applicationId },
    });
  },
  async refunds(id) {
    const res = await request<RawVendorCreditRefund[] | { data?: RawVendorCreditRefund[] }>(
      'GET',
      '/api/vendor-credits/{vendorCreditId}/refund',
      { path: { vendorCreditId: id } },
    );
    const rows = Array.isArray(res) ? res : (res.data ?? []);
    const voided = rows.length
      ? await voidedIds(
          'RefundVendorCredit',
          rows.map((r) => String(r.id)),
        )
      : new Set<string>();
    return rows.map((r) => mapRefund(r, voided.has(String(r.id))));
  },
  async recordRefund(id, input, idempotencyKey) {
    await request('POST', '/api/vendor-credits/{vendorCreditId}/refund', {
      path: { vendorCreditId: id },
      body: refundBody(input),
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  },
  async voidRefund(refundId, reason) {
    await request('POST', '/api/vendor-credits/refunds/{id}/void', {
      path: { id: refundId },
      body: reasonBody(reason),
    });
  },
};
