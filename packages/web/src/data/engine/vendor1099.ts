/** M7-3a 1099 tracking (`/api/ob/vendors/{id}/tax-profile`, `/api/ob/1099/*`, `/api/ob/reports/1099-*`). */
import { api } from '@/lib/api/client';
import { ApiError, parseApiError } from '@/lib/api/errors';
import { toCents } from '@/lib/api/normalize';
import type {
  TaxFormAccountBox,
  TaxFormBoxes,
  TaxIdType,
  Vendor1099Detail,
  Vendor1099DetailRow,
  Vendor1099Summary,
  VendorTaxProfile,
  VendorTaxProfileInput,
} from '../types';
import { request } from './http';

interface RawProfile {
  vendorId: number;
  track1099: boolean;
  taxIdType: TaxIdType | null;
  taxIdMasked: string | null;
  hasTaxId: boolean;
  encryptionAvailable: boolean;
}

interface RawSummary {
  year: number;
  include: 'above_threshold' | 'all';
  thresholds: Record<string, number>;
  thresholdsProvisional: boolean;
  vendors: {
    vendorId: number;
    vendorName: string;
    taxIdMasked: string | null;
    missingTaxId: boolean;
    boxes: Record<string, number>;
    total: number;
    aboveThreshold: boolean;
  }[];
  totals: { boxes: Record<string, number>; total: number };
}

interface RawDetailRow {
  date: string;
  vendorId: number;
  vendorName: string;
  documentType: Vendor1099DetailRow['documentType'];
  documentNumber: string | null;
  billNumber: string | null;
  accountName: string;
  box: string;
  amount: number;
  reason?: string;
}

const centsMap = (m: Record<string, number>) =>
  Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, toCents(v)]));

/** A 404 without a known error code means the engine has no 1099 module. */
const notInstalled = (err: unknown) => err instanceof ApiError && err.status === 404 && !err.codes.length;

export function mapProfile(raw: RawProfile): VendorTaxProfile {
  return {
    vendorId: String(raw.vendorId),
    track1099: Boolean(raw.track1099),
    taxIdType: raw.taxIdType ?? null,
    taxIdMasked: raw.taxIdMasked ?? null,
    hasTaxId: Boolean(raw.hasTaxId),
    encryptionAvailable: Boolean(raw.encryptionAvailable),
  };
}

export function mapSummary(raw: RawSummary): Vendor1099Summary {
  return {
    year: raw.year,
    include: raw.include,
    thresholds: centsMap(raw.thresholds),
    provisional: Boolean(raw.thresholdsProvisional),
    vendors: raw.vendors.map((v) => ({
      vendorId: String(v.vendorId),
      vendorName: v.vendorName,
      taxIdMasked: v.taxIdMasked,
      missingTaxId: v.missingTaxId,
      boxes: centsMap(v.boxes),
      total: toCents(v.total),
      aboveThreshold: v.aboveThreshold,
    })),
    totals: { boxes: centsMap(raw.totals.boxes), total: toCents(raw.totals.total) },
  };
}

const mapRow = (r: RawDetailRow): Vendor1099DetailRow => ({
  date: r.date,
  vendorId: String(r.vendorId),
  vendorName: r.vendorName,
  documentType: r.documentType,
  documentNumber: r.documentNumber,
  billNumber: r.billNumber,
  accountName: r.accountName,
  box: r.box,
  amount: toCents(r.amount),
  ...(r.reason ? { reason: r.reason } : {}),
});

export const vendor1099Engine = {
  async vendorTaxProfile(vendorId: string): Promise<VendorTaxProfile | null> {
    try {
      const raw = await request<RawProfile>('GET', '/api/ob/vendors/{id}/tax-profile', {
        path: { id: vendorId },
      });
      return mapProfile(raw);
    } catch (err) {
      if (notInstalled(err)) return null;
      throw err;
    }
  },

  async saveVendorTaxProfile(vendorId: string, input: VendorTaxProfileInput): Promise<VendorTaxProfile> {
    const body: Record<string, unknown> = { track_1099: input.track1099 };
    if (input.taxIdType !== undefined) body.tax_id_type = input.taxIdType;
    if (input.taxId !== undefined) body.tax_id = input.taxId;
    const raw = await request<RawProfile>('PUT', '/api/ob/vendors/{id}/tax-profile', {
      path: { id: vendorId },
      body,
    });
    return mapProfile(raw);
  },

  async taxFormBoxes(year: number): Promise<TaxFormBoxes | null> {
    try {
      const raw = await request<{
        year: number;
        thresholdsSourceYear: number;
        thresholdsProvisional: boolean;
        boxes: { code: string; name: string; threshold: number }[];
      }>('GET', '/api/ob/1099/boxes', { query: { year } });
      return {
        year: raw.year,
        thresholdsSourceYear: raw.thresholdsSourceYear,
        provisional: Boolean(raw.thresholdsProvisional),
        boxes: raw.boxes.map((b) => ({ code: b.code, name: b.name, threshold: toCents(b.threshold) })),
      };
    } catch (err) {
      if (notInstalled(err)) return null;
      throw err;
    }
  },

  async taxFormAccountBoxes(): Promise<TaxFormAccountBox[]> {
    const raw = await request<{ mappings: { accountId: number; box: string }[] }>(
      'GET',
      '/api/ob/1099/account-boxes',
    );
    return raw.mappings.map((m) => ({ accountId: String(m.accountId), box: m.box }));
  },

  async saveTaxFormAccountBoxes(mappings: TaxFormAccountBox[]): Promise<TaxFormAccountBox[]> {
    const raw = await request<{ mappings: { accountId: number; box: string }[] }>(
      'PUT',
      '/api/ob/1099/account-boxes',
      { body: { mappings: mappings.map((m) => ({ account_id: Number(m.accountId), box: m.box })) } },
    );
    return raw.mappings.map((m) => ({ accountId: String(m.accountId), box: m.box }));
  },

  async vendor1099Summary(year: number, include: 'above_threshold' | 'all'): Promise<Vendor1099Summary> {
    return mapSummary(
      await request<RawSummary>('GET', '/api/ob/reports/1099-summary', { query: { year, include } }),
    );
  },

  async vendor1099Detail(year: number, vendorId?: string): Promise<Vendor1099Detail> {
    const raw = await request<{ year: number; rows: RawDetailRow[]; excluded: RawDetailRow[] }>(
      'GET',
      '/api/ob/reports/1099-detail',
      { query: { year, vendor_id: vendorId } },
    );
    return { year: raw.year, rows: raw.rows.map(mapRow), excluded: raw.excluded.map(mapRow) };
  },

  /** The summary CSV; full tax IDs only when asked and allowed (the engine checks and audit-logs). */
  async export1099Csv(
    year: number,
    include: 'above_threshold' | 'all',
    fullTaxIds: boolean,
  ): Promise<{ blob: Blob; fileName: string }> {
    type Call = (
      url: string,
      init: { params: { query: Record<string, unknown> }; parseAs: 'blob' },
    ) => Promise<{ data?: unknown; error?: unknown; response: Response }>;
    const fn = (api as unknown as { GET: Call }).GET;
    const { data, error, response } = await fn('/api/ob/reports/1099-summary/export', {
      params: { query: { year, include, ...(fullTaxIds ? { full_tax_ids: true } : {}) } },
      parseAs: 'blob',
    });
    if (!response.ok) throw parseApiError(response.status, error);
    return { blob: data as Blob, fileName: `1099-summary-${year}.csv` };
  },
};
