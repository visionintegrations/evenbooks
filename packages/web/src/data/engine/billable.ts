/** M7-3b billable expenses: settings (`/api/ob/billable/settings`) and charges (`/api/ob/billable-charges`). */
import { ApiError } from '@/lib/api/errors';
import { bool, toCents } from '@/lib/api/normalize';
import type { BillableCharge, BillableSettings, BillableSourceType } from '../types';
import { request } from './http';

interface RawBillableSettings {
  enabled?: boolean | number;
  defaultMarkupPercent?: number | string | null;
  incomeAccountId?: number | null;
  markupAccountId?: number | null;
}

export interface RawBillableCharge {
  id: number;
  sourceType: string;
  sourceId: number;
  sourceLineIndex: number;
  sourceDate: string;
  sourceNumber?: string | null;
  projectId?: number | null;
  customerId: number;
  description?: string | null;
  costAmount: number | string;
  currencyCode?: string | null;
  status: string;
  markupPercent?: number | string | null;
  markupAmount?: number | string | null;
  invoiceId?: number | null;
}

const OFF: BillableSettings = {
  enabled: false,
  defaultMarkupPercent: 0,
  incomeAccountId: null,
  markupAccountId: null,
};

const idOrNull = (v: number | null | undefined) => (v ? String(v) : null);
const unwrap = <T>(r: T | { data: T }): T =>
  r && typeof r === 'object' && 'data' in r ? (r as { data: T }).data : (r as T);

function mapSettings(r: RawBillableSettings): BillableSettings {
  return {
    enabled: bool(r.enabled),
    defaultMarkupPercent: Number(r.defaultMarkupPercent ?? 0),
    incomeAccountId: idOrNull(r.incomeAccountId),
    markupAccountId: idOrNull(r.markupAccountId),
  };
}

export function mapBillableCharge(r: RawBillableCharge): BillableCharge {
  return {
    id: String(r.id),
    sourceType: r.sourceType as BillableSourceType,
    sourceId: String(r.sourceId),
    sourceLineIndex: Number(r.sourceLineIndex),
    sourceDate: String(r.sourceDate).slice(0, 10),
    sourceNumber: r.sourceNumber || null,
    projectId: idOrNull(r.projectId),
    customerId: String(r.customerId),
    description: r.description ?? null,
    cost: toCents(r.costAmount),
    currencyCode: r.currencyCode ?? '',
    status: r.status === 'billed' ? 'billed' : 'unbilled',
    markupPercent: r.markupPercent === null || r.markupPercent === undefined ? null : Number(r.markupPercent),
    markupAmount: toCents(r.markupAmount),
    invoiceId: idOrNull(r.invoiceId),
  };
}

export async function getBillableSettings(): Promise<BillableSettings> {
  try {
    const r = await request<RawBillableSettings | { data: RawBillableSettings }>(
      'GET',
      '/api/ob/billable/settings',
    );
    return mapSettings(unwrap(r));
  } catch (err) {
    // An engine without M7-3b: billable is simply off.
    if (err instanceof ApiError && err.status === 404) return { ...OFF };
    throw err;
  }
}

export async function saveBillableSettings(s: BillableSettings): Promise<BillableSettings> {
  const r = await request<RawBillableSettings | { data: RawBillableSettings }>(
    'PUT',
    '/api/ob/billable/settings',
    {
      body: {
        enabled: s.enabled,
        defaultMarkupPercent: s.defaultMarkupPercent,
        incomeAccountId: s.incomeAccountId ? Number(s.incomeAccountId) : null,
        markupAccountId: s.markupAccountId ? Number(s.markupAccountId) : null,
      },
    },
  );
  return mapSettings(unwrap(r));
}

export async function listBillableCharges(opts: {
  customerId: string;
  status?: 'unbilled' | 'billed';
}): Promise<BillableCharge[]> {
  const r = await request<{ data: RawBillableCharge[] }>('GET', '/api/ob/billable-charges', {
    query: { customer_id: opts.customerId, status: opts.status },
  });
  return (r.data ?? []).map(mapBillableCharge);
}

export async function getBillableCharge(id: string): Promise<BillableCharge> {
  const r = await request<RawBillableCharge | { data: RawBillableCharge }>(
    'GET',
    '/api/ob/billable-charges/{id}',
    { path: { id } },
  );
  return mapBillableCharge(unwrap(r));
}
