/**
 * Engine side of `sds()`: estimates (upstream `/api/sale-estimates` + B2 `/api/ob/estimates`), delayed
 * charges/credits and statements (B3). Wire shapes are pinned in `sales-docs.test.ts`.
 */
import { storedRateText } from '@/features/currencies/doc-fx';
import { ApiError, errorMessage } from '@/lib/api/errors';
import { centsToNumber, str, toCents } from '@/lib/api/normalize';
import type {
  AcceptanceLink,
  DelayedInput,
  DelayedTxn,
  EstimateDetail,
  EstimateInput,
  EstimateProgress,
  EstimateStatus,
  EstimateSummary,
  ProgressBody,
  SalesDocModules,
  SalesDocsSource,
  SavedEstimate,
  StatementParams,
  StatementPreview,
  StatementRecord,
  StatementRecipient,
} from '../sales-docs';
import { LIST_LIMIT } from '../types';
import { request, requestBlob, type EnginePath } from './http';

// ---- feature detection ------------------------------------------------------------------------------------

let modulesPromise: Promise<SalesDocModules> | null = null;

/** 404 = the module is not installed; any other failure counts as installed (the screen then shows the error). */
async function probe(url: EnginePath, query: Record<string, string | number>): Promise<boolean> {
  try {
    await request('GET', url, { query });
    return true;
  } catch (err) {
    return !(err instanceof ApiError && err.status === 404);
  }
}

export function salesDocModules(): Promise<SalesDocModules> {
  modulesPromise ??= Promise.all([
    probe('/api/ob/estimates/statuses', { ids: '' }),
    probe('/api/ob/delayed-transactions', { pageSize: 1 }),
    probe('/api/ob/statements', { customerId: 0 }),
  ]).then(([estimates, delayed, statements]) => ({ estimates, delayed, statements }));
  return modulesPromise;
}

export function resetSalesDocModules(): void {
  modulesPromise = null;
}

// ---- estimates --------------------------------------------------------------------------------------------

interface RawEntry {
  index?: number;
  itemId: number;
  description?: string | null;
  quantity: number;
  rate: number;
  amount?: number | null;
  total?: number | null;
  taxRateId?: number | null;
}

export interface RawEstimate {
  id: number;
  estimateNumber?: string | null;
  customerId: number;
  customer?: { displayName?: string } | null;
  estimateDate: string;
  expirationDate: string;
  reference?: string | null;
  note?: string | null;
  total?: number | null;
  amount?: number | null;
  exchangeRate?: number | string | null;
  subtotal?: number | null;
  discount?: number | null;
  discountType?: string | null;
  entries?: RawEntry[];
}

const STATUSES: EstimateStatus[] = ['pending', 'accepted', 'rejected', 'closed', 'converted'];
const asStatus = (s: unknown): EstimateStatus =>
  STATUSES.includes(s as EstimateStatus) ? (s as EstimateStatus) : 'pending';

const day = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 10) : '');

/** `memo` comes from `/api/ob/estimates/{id}/memo`: the engine's own text fields are customer-facing. */
export function mapEstimateDetail(r: RawEstimate, memo = ''): EstimateDetail {
  const entries = [...(r.entries ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return {
    id: String(r.id),
    estimateNo: r.estimateNumber ?? '',
    customerId: String(r.customerId),
    estimateDate: day(r.estimateDate),
    expirationDate: day(r.expirationDate),
    reference: str(r.reference) ?? '',
    message: str(r.note) ?? '',
    memo,
    discount:
      r.discount && Number(r.discount) > 0
        ? { kind: r.discountType === 'percentage' ? 'percent' : 'value', value: Number(r.discount) }
        : null,
    lines: entries.map((e) => ({
      productId: String(e.itemId),
      description: e.description ?? '',
      qty: Number(e.quantity),
      rate: Number(e.rate),
      amount: toCents(e.amount ?? Number(e.quantity) * Number(e.rate)),
      taxRateId: e.taxRateId ? String(e.taxRateId) : null,
    })),
    subtotal: toCents(r.subtotal),
    total: toCents(r.total ?? r.amount),
    exchangeRate: storedRateText(r.exchangeRate),
  };
}

/** Body for POST/PUT /api/sale-estimates. `delivered: true`: a saved estimate counts as sent (QBO has no draft). */
export function estimateBody(input: EstimateInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    customerId: Number(input.customerId),
    estimateDate: input.estimateDate,
    expirationDate: input.expirationDate,
    note: input.message || undefined,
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
  if (input.estimateNo.trim()) body.estimateNumber = input.estimateNo.trim();
  // M8-FX slice 3: only a foreign estimate carries a rate.
  if (input.exchangeRate) body.exchangeRate = input.exchangeRate;
  if (input.discount && input.discount.value > 0) {
    body.discount = input.discount.value;
    body.discountType = input.discount.kind === 'percent' ? 'percentage' : 'amount';
  } else {
    body.discount = 0;
  }
  return body;
}

async function listEstimates(): Promise<EstimateSummary[]> {
  const res = await request<{ data: RawEstimate[] }>('GET', '/api/sale-estimates', {
    query: { page: 1, page_size: LIST_LIMIT, column_sort_by: 'estimate_date', sort_order: 'desc' },
  });
  const rows = res.data ?? [];
  const statuses = rows.length
    ? await request<{ data: { estimateId: number; status: string; isPartiallyInvoiced: boolean }[] }>(
        'GET',
        '/api/ob/estimates/statuses',
        { query: { ids: rows.map((r) => r.id).join(',') } },
      )
    : { data: [] };
  const byId = new Map(statuses.data.map((s) => [s.estimateId, s]));
  return rows.map((r) => {
    const s = byId.get(r.id);
    return {
      id: String(r.id),
      estimateNo: r.estimateNumber ?? '',
      customerId: String(r.customerId),
      customerName: r.customer?.displayName ?? '',
      estimateDate: day(r.estimateDate),
      expirationDate: day(r.expirationDate),
      total: toCents(r.total ?? r.amount),
      status: asStatus(s?.status),
      partiallyInvoiced: Boolean(s?.isPartiallyInvoiced),
    };
  });
}

interface RawProgress {
  estimateId: number;
  estimateNumber?: string | null;
  customerId: number;
  status: string;
  isClosed?: boolean;
  isPartiallyInvoiced?: boolean;
  acceptedBy?: string | null;
  acceptedAt?: string | null;
  declinedBy?: string | null;
  respondedVia?: string | null;
  total?: number | null;
  invoicedAmount?: number | null;
  remainingAmount?: number | null;
  lines?: {
    index: number;
    itemId?: number | null;
    description?: string | null;
    amount: number;
    invoicedToDate: number;
    remaining: number;
  }[];
  invoices?: {
    invoiceId: number;
    invoiceNo?: string | null;
    invoiceDate?: string | null;
    amount?: number | null;
    kind?: string | null;
  }[];
}

export function mapProgress(r: RawProgress): EstimateProgress {
  return {
    estimateId: String(r.estimateId),
    estimateNo: r.estimateNumber ?? '',
    customerId: String(r.customerId),
    status: asStatus(r.status),
    isClosed: Boolean(r.isClosed),
    partiallyInvoiced: Boolean(r.isPartiallyInvoiced),
    acceptedBy: r.acceptedBy ?? null,
    acceptedAt: r.acceptedAt ? day(r.acceptedAt) : null,
    declinedBy: r.declinedBy ?? null,
    respondedVia: r.respondedVia ?? null,
    total: toCents(r.total),
    invoicedAmount: toCents(r.invoicedAmount),
    remainingAmount: toCents(r.remainingAmount),
    lines: (r.lines ?? []).map((l) => ({
      index: l.index,
      itemId: l.itemId ? String(l.itemId) : null,
      description: l.description ?? '',
      amount: toCents(l.amount),
      invoicedToDate: toCents(l.invoicedToDate),
      remaining: toCents(l.remaining),
    })),
    invoices: (r.invoices ?? []).map((i) => ({
      invoiceId: String(i.invoiceId),
      invoiceNo: i.invoiceNo ?? '',
      invoiceDate: i.invoiceDate ? day(i.invoiceDate) : null,
      amount: toCents(i.amount),
      kind: i.kind ?? '',
    })),
  };
}

/** Wire body of POST /api/ob/estimates/:id/progress-invoices (amounts in currency units). */
export function progressWireBody(body: ProgressBody): Record<string, unknown> {
  if (body.mode === 'percentage') return { mode: 'percentage', percentage: body.percentage };
  if (body.mode === 'lines')
    return {
      mode: 'lines',
      lines: body.lines.map((l) => ({
        estimateEntryIndex: l.estimateEntryIndex,
        amount: centsToNumber(l.amount),
      })),
    };
  return { mode: 'remaining' };
}

const linkOf = (r: { url: string; expiresAt?: string | null }): AcceptanceLink => ({
  url: r.url,
  expiresAt: r.expiresAt ?? null,
});

// ---- delayed charges/credits ------------------------------------------------------------------------------

interface RawDelayed {
  id: number;
  type: 'charge' | 'credit';
  customerId: number;
  transactionDate: string;
  transactionNo?: string | null;
  memo?: string | null;
  total: number;
  status: 'open' | 'closed';
  invoiceId?: number | null;
  lines?: {
    index: number;
    itemId?: number | null;
    description?: string | null;
    quantity: number;
    rate: number;
    amount: number;
  }[];
}

export function mapDelayed(r: RawDelayed): DelayedTxn {
  return {
    id: String(r.id),
    type: r.type === 'credit' ? 'credit' : 'charge',
    customerId: String(r.customerId),
    date: day(r.transactionDate),
    number: r.transactionNo ?? '',
    memo: r.memo ?? '',
    total: toCents(r.total),
    status: r.status === 'closed' ? 'closed' : 'open',
    invoiceId: r.invoiceId ? String(r.invoiceId) : null,
    lines: [...(r.lines ?? [])]
      .sort((a, b) => a.index - b.index)
      .map((l) => ({
        productId: l.itemId ? String(l.itemId) : '',
        description: l.description ?? '',
        qty: Number(l.quantity),
        rate: Number(l.rate),
        amount: toCents(l.amount),
      })),
  };
}

export function delayedBody(input: DelayedInput): Record<string, unknown> {
  return {
    type: input.type,
    customerId: Number(input.customerId),
    transactionDate: input.date,
    ...(input.number.trim() ? { transactionNo: input.number.trim() } : {}),
    ...(input.memo.trim() ? { memo: input.memo.trim() } : {}),
    lines: input.lines.map((l) => ({
      itemId: Number(l.productId),
      ...(l.description ? { description: l.description } : {}),
      quantity: l.qty,
      rate: l.rate,
    })),
  };
}

// ---- statements -------------------------------------------------------------------------------------------

/** Query of the statement endpoints; start/end only for the types that use a date range. */
export function statementQuery(p: StatementParams): Record<string, string> {
  const q: Record<string, string> = { statementType: p.statementType, statementDate: p.statementDate };
  if (p.statementType !== 'open_item') {
    if (p.startDate) q.startDate = p.startDate;
    if (p.endDate) q.endDate = p.endDate;
  }
  return q;
}

interface RawRecord {
  id: number;
  customerId: number;
  customerName?: string | null;
  statementType: StatementRecord['statementType'];
  statementDate: string;
  startDate?: string | null;
  endDate?: string | null;
  endingBalance: number;
}

const mapRecord = (r: RawRecord): StatementRecord => ({
  id: String(r.id),
  customerId: String(r.customerId),
  customerName: r.customerName ?? '',
  statementType: r.statementType,
  statementDate: day(r.statementDate),
  startDate: r.startDate ? day(r.startDate) : null,
  endDate: r.endDate ? day(r.endDate) : null,
  endingBalance: toCents(r.endingBalance),
});

interface RawPreview {
  customer: { displayName: string };
  openingBalance: number | null;
  endingBalance: number;
  lines: { date: string; type: string; number: string | null; amount: number; balance: number }[];
  openItems: {
    date: string;
    type: string;
    number: string | null;
    dueDate: string | null;
    openBalance: number;
  }[];
}

// ---- the source -------------------------------------------------------------------------------------------

export const engineSalesDocs: SalesDocsSource = {
  modules: salesDocModules,
  estimates: listEstimates,
  estimate: async (id) => {
    const [raw, memo] = await Promise.all([
      request<RawEstimate>('GET', '/api/sale-estimates/{id}', { path: { id } }),
      request<{ memo?: string | null }>('GET', '/api/ob/estimates/{id}/memo', { path: { id } }),
    ]);
    return mapEstimateDetail(raw, str(memo.memo) ?? '');
  },
  saveEstimate: async (id, input) => {
    const body = estimateBody(input);
    const saved = id
      ? await request<RawEstimate>('PUT', '/api/sale-estimates/{id}', { path: { id }, body })
      : await request<RawEstimate>('POST', '/api/sale-estimates', { body });
    const savedId = String(saved.id ?? id);
    // The internal memo is stored apart from the estimate so it never reaches the customer.
    // A failure here must not reject: the estimate exists now, and a retry from the form would create a second one.
    const result: SavedEstimate = { id: savedId, estimateNo: saved.estimateNumber ?? input.estimateNo };
    if (id || input.memo) {
      try {
        await request('PUT', '/api/ob/estimates/{id}/memo', {
          path: { id: savedId },
          body: { memo: input.memo },
        });
      } catch (err) {
        result.memoError = errorMessage(err);
      }
    }
    return result;
  },
  deleteEstimate: async (id) => {
    await request('DELETE', '/api/sale-estimates/{id}', { path: { id } });
  },
  estimateProgress: async (id) =>
    mapProgress(await request<RawProgress>('GET', '/api/ob/estimates/{id}/summary', { path: { id } })),
  updateEstimateStatus: async (id, update) =>
    mapProgress(
      await request<RawProgress>('PUT', '/api/ob/estimates/{id}/status', {
        path: { id },
        body: {
          status: update.status,
          ...(update.acceptedBy ? { acceptedBy: update.acceptedBy } : {}),
          ...(update.acceptedDate ? { acceptedDate: update.acceptedDate } : {}),
        },
      }),
    ),
  acceptanceLink: async (id) => {
    const res = await request<{ data: { url: string; expiresAt: string | null } | null }>(
      'GET',
      '/api/ob/estimates/{id}/acceptance-link',
      { path: { id } },
    );
    return res.data ? linkOf(res.data) : null;
  },
  createAcceptanceLink: async (id, expiryDate) =>
    linkOf(
      await request<{ url: string; expiresAt: string }>('POST', '/api/ob/estimates/{id}/acceptance-link', {
        path: { id },
        body: expiryDate ? { expiryDate } : {},
      }),
    ),
  revokeAcceptanceLink: async (id) => {
    await request('DELETE', '/api/ob/estimates/{id}/acceptance-link', { path: { id } });
  },
  createProgressInvoice: async (id, input) => {
    const res = await request<{ invoiceId: number }>('POST', '/api/ob/estimates/{id}/progress-invoices', {
      path: { id },
      body: {
        ...progressWireBody(input.body),
        invoiceDate: input.invoiceDate,
        dueDate: input.dueDate,
        ...(input.invoiceNo.trim() ? { invoiceNo: input.invoiceNo.trim() } : {}),
      },
    });
    return { invoiceId: String(res.invoiceId) };
  },
  sourceEstimate: async (invoiceId) => {
    const res = await request<{ data: { estimateId: number; estimateNumber?: string | null } | null }>(
      'GET',
      '/api/ob/invoices/{id}/source-estimate',
      { path: { id: invoiceId } },
    );
    return res.data
      ? { estimateId: String(res.data.estimateId), estimateNo: res.data.estimateNumber ?? '' }
      : null;
  },
  delayedTxns: async (opts) => {
    const res = await request<{ data: RawDelayed[] }>('GET', '/api/ob/delayed-transactions', {
      query: { customerId: opts.customerId, status: opts.status, invoiceId: opts.invoiceId, pageSize: 200 },
    });
    return (res.data ?? []).map(mapDelayed);
  },
  delayedTxn: async (id) =>
    mapDelayed(await request<RawDelayed>('GET', '/api/ob/delayed-transactions/{id}', { path: { id } })),
  saveDelayed: async (id, input) => {
    const body = delayedBody(input);
    const saved = id
      ? await request<RawDelayed>('PUT', '/api/ob/delayed-transactions/{id}', { path: { id }, body })
      : await request<RawDelayed>('POST', '/api/ob/delayed-transactions', { body });
    return { id: String(saved.id ?? id) };
  },
  deleteDelayed: async (id) => {
    await request('DELETE', '/api/ob/delayed-transactions/{id}', { path: { id } });
  },
  statementRecipients: async (params, status) => {
    const res = await request<{
      recipients: {
        customerId: number;
        displayName: string;
        email: string | null;
        balance: number;
        overdue: boolean;
      }[];
    }>('GET', '/api/ob/statements/recipients', {
      query: { ...statementQuery(params), customerBalanceStatus: status },
    });
    const recipients: StatementRecipient[] = (res.recipients ?? []).map((r) => ({
      customerId: String(r.customerId),
      name: r.displayName,
      email: r.email ?? '',
      balance: toCents(r.balance),
      overdue: Boolean(r.overdue),
    }));
    return recipients;
  },
  statementPreview: async (customerId, params) => {
    const r = await request<RawPreview>('GET', '/api/ob/customers/{id}/statement', {
      path: { id: customerId },
      query: statementQuery(params),
    });
    return {
      customerName: r.customer?.displayName ?? '',
      openingBalance: r.openingBalance === null ? null : toCents(r.openingBalance),
      endingBalance: toCents(r.endingBalance),
      lines: (r.lines ?? []).map((l) => ({
        date: day(l.date),
        type: l.type,
        number: l.number ?? '',
        amount: toCents(l.amount),
        balance: toCents(l.balance),
      })),
      openItems: (r.openItems ?? []).map((l) => ({
        date: day(l.date),
        type: l.type,
        number: l.number ?? '',
        dueDate: l.dueDate ? day(l.dueDate) : null,
        openBalance: toCents(l.openBalance),
      })),
    } satisfies StatementPreview;
  },
  statementPdf: (customerId, params) =>
    requestBlob('/api/ob/customers/{id}/statement/pdf', {
      path: { id: customerId },
      query: statementQuery(params),
    }),
  saveStatements: async (params, customerIds) => {
    const res = await request<{ statements: RawRecord[] }>('POST', '/api/ob/statements', {
      body: { ...statementQuery(params), customerIds: customerIds.map(Number) },
    });
    return (res.statements ?? []).map(mapRecord);
  },
  statements: async (customerId) => {
    const res = await request<{ statements: RawRecord[] }>('GET', '/api/ob/statements', {
      query: { customerId },
    });
    return (res.statements ?? []).map(mapRecord);
  },
  savedStatementPdf: (id) => requestBlob('/api/ob/statements/{id}/pdf', { path: { id } }),
};
