// MOCK DATA. Sample 1099 tracking for "Explore with sample data": kept in memory, never sent anywhere.
import type { DataSource } from '@/data/source';
import type {
  TaxFormAccountBox,
  TaxFormBoxes,
  Vendor1099DetailRow,
  Vendor1099Summary,
  VendorTaxProfile,
} from '@/data/types';
import { VENDORS } from './fixtures/purchases';

const latency = <T>(value: T, ms = 60): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

/** Mirrors the server's per-year data (Vendor1099.constants.ts); the server is the source of truth. */
const GENERAL_BY_YEAR: Record<number, number> = {
  2024: 600_00,
  2025: 600_00,
  2026: 2_000_00,
  2027: 2_100_00,
};
const BOX_NAMES: [string, string][] = [
  ['NEC-1', '1099-NEC box 1: Nonemployee compensation'],
  ['MISC-1', '1099-MISC box 1: Rents'],
  ['MISC-2', '1099-MISC box 2: Royalties'],
  ['MISC-3', '1099-MISC box 3: Other income'],
  ['MISC-6', '1099-MISC box 6: Medical and health care payments'],
  ['MISC-10', '1099-MISC box 10: Gross proceeds paid to an attorney'],
];

function boxesFor(year: number): TaxFormBoxes {
  const years = Object.keys(GENERAL_BY_YEAR).map(Number);
  const source = GENERAL_BY_YEAR[year]
    ? year
    : year < Math.min(...years)
      ? Math.min(...years)
      : Math.max(...years);
  const general = GENERAL_BY_YEAR[source]!;
  return {
    year,
    thresholdsSourceYear: source,
    provisional: source !== year || source === 2027,
    boxes: BOX_NAMES.map(([code, name]) => ({
      code,
      name,
      threshold: code === 'MISC-2' ? 10_00 : code === 'MISC-10' ? 600_00 : general,
    })),
  };
}

const vendorName = (id: string) => VENDORS.find((v) => v.id === id)?.displayName ?? id;

const PROFILES: VendorTaxProfile[] = [
  {
    vendorId: 'v02',
    track1099: true,
    taxIdType: 'ssn',
    taxIdMasked: '***-**-4321',
    hasTaxId: true,
    encryptionAvailable: true,
  },
  {
    vendorId: 'v03',
    track1099: true,
    taxIdType: null,
    taxIdMasked: null,
    hasTaxId: false,
    encryptionAvailable: true,
  },
];
const MAPPINGS: TaxFormAccountBox[] = [
  { accountId: 'exp1', box: 'MISC-1' },
  { accountId: 'exp5', box: 'NEC-1' },
];

let profiles = structuredClone(PROFILES);
let mappings = structuredClone(MAPPINGS);

export function resetVendor1099Mock(): void {
  profiles = structuredClone(PROFILES);
  mappings = structuredClone(MAPPINGS);
}

/** Fixed sample payments (cents), by year of payment. */
function rows(year: number): { rows: Vendor1099DetailRow[]; excluded: Vendor1099DetailRow[] } {
  const row = (
    date: string,
    vendorId: string,
    documentType: Vendor1099DetailRow['documentType'],
    documentNumber: string,
    accountName: string,
    box: string,
    amount: number,
    reason?: string,
  ): Vendor1099DetailRow => ({
    date: `${year}-${date}`,
    vendorId,
    vendorName: vendorName(vendorId),
    documentType,
    documentNumber,
    billNumber: documentType === 'bill_payment' ? 'B-204' : null,
    accountName,
    box,
    amount,
    ...(reason ? { reason } : {}),
  });
  const tracked = new Set(profiles.filter((p) => p.track1099).map((p) => p.vendorId));
  const mapped = new Set(mappings.map((m) => m.box));
  const keep = (r: Vendor1099DetailRow) => tracked.has(r.vendorId) && mapped.has(r.box);
  return {
    rows: [
      row('02-14', 'v02', 'bill_payment', 'BP-31', 'Linen rental', 'NEC-1', 1_450_00),
      row('06-30', 'v02', 'expense', 'CHK-1188', 'Linen rental', 'NEC-1', 1_200_00),
      row('09-01', 'v03', 'expense', 'CHK-1240', 'Rent', 'MISC-1', 850_00),
    ].filter(keep),
    excluded: [
      row('04-03', 'v02', 'expense', 'CC-77', 'Linen rental', 'NEC-1', 300_00, 'credit_card'),
    ].filter(keep),
  };
}

function summary(year: number, include: 'above_threshold' | 'all'): Vendor1099Summary {
  const t = boxesFor(year);
  const thresholds = Object.fromEntries(t.boxes.map((b) => [b.code, b.threshold]));
  const { rows: detail } = rows(year);
  const vendors = profiles
    .filter((p) => p.track1099)
    .map((p) => {
      const boxes = Object.fromEntries(t.boxes.map((b) => [b.code, 0])) as Record<string, number>;
      for (const r of detail.filter((d) => d.vendorId === p.vendorId))
        boxes[r.box] = (boxes[r.box] ?? 0) + r.amount;
      const total = Object.values(boxes).reduce((s, c) => s + c, 0);
      return {
        vendorId: p.vendorId,
        vendorName: vendorName(p.vendorId),
        taxIdMasked: p.taxIdMasked,
        missingTaxId: !p.hasTaxId,
        boxes,
        total,
        aboveThreshold: Object.entries(boxes).some(([b, c]) => c > 0 && c >= (thresholds[b] ?? Infinity)),
      };
    })
    .filter((v) => include === 'all' || v.aboveThreshold);
  const totals = Object.fromEntries(
    t.boxes.map((b) => [b.code, vendors.reduce((s, v) => s + (v.boxes[b.code] ?? 0), 0)]),
  );
  return {
    year,
    include,
    thresholds,
    provisional: t.provisional,
    vendors,
    totals: { boxes: totals, total: vendors.reduce((s, v) => s + v.total, 0) },
  };
}

export const vendor1099Mock: Pick<
  DataSource,
  | 'vendorTaxProfile'
  | 'saveVendorTaxProfile'
  | 'taxFormBoxes'
  | 'taxFormAccountBoxes'
  | 'saveTaxFormAccountBoxes'
  | 'vendor1099Summary'
  | 'vendor1099Detail'
  | 'export1099Csv'
> = {
  vendorTaxProfile: (vendorId) =>
    latency(
      profiles.find((p) => p.vendorId === vendorId) ?? {
        vendorId,
        track1099: false,
        taxIdType: null,
        taxIdMasked: null,
        hasTaxId: false,
        encryptionAvailable: true,
      },
    ),
  saveVendorTaxProfile: async (vendorId, input) => {
    const current = await vendor1099Mock.vendorTaxProfile(vendorId);
    if (input.taxId && !/^\d{9}$/.test(input.taxId.replace(/-/g, '').trim())) {
      throw new Error('A tax ID has 9 digits (dashes are allowed).');
    }
    const type = input.taxIdType !== undefined ? input.taxIdType : (current?.taxIdType ?? null);
    if (input.taxId && !type) throw new Error('Choose the tax ID type (EIN or SSN) for this tax ID.');
    const last4 =
      input.taxId === null
        ? null
        : input.taxId
          ? input.taxId.replace(/-/g, '').trim().slice(-4)
          : (current?.taxIdMasked?.slice(-4) ?? null);
    const next: VendorTaxProfile = {
      vendorId,
      track1099: input.track1099,
      taxIdType: type,
      taxIdMasked: last4 ? (type === 'ein' ? `**-***${last4}` : `***-**-${last4}`) : null,
      hasTaxId: Boolean(last4),
      encryptionAvailable: true,
    };
    profiles = [...profiles.filter((p) => p.vendorId !== vendorId), next];
    return latency(next);
  },
  taxFormBoxes: (year) => latency(boxesFor(year)),
  taxFormAccountBoxes: () => latency(mappings),
  saveTaxFormAccountBoxes: (next) => {
    mappings = structuredClone(next);
    return latency(mappings);
  },
  vendor1099Summary: (year, include) => latency(summary(year, include)),
  vendor1099Detail: (year, vendorId) => {
    const r = rows(year);
    const keep = (x: Vendor1099DetailRow) => !vendorId || x.vendorId === vendorId;
    return latency({ year, rows: r.rows.filter(keep), excluded: r.excluded.filter(keep) });
  },
  export1099Csv: async (year) => ({
    blob: new Blob(['Sample data: nothing was exported.\r\n'], { type: 'text/csv' }),
    fileName: `1099-summary-${year}-sample.csv`,
  }),
};
