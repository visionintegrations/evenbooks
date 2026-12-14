/**
 * Evenbooks M7-3a: 1099 form boxes and reporting thresholds.
 *
 * Thresholds are data keyed by the tax year of the PAYMENT (cash basis), so a
 * law change is a new row here, never a code change. Sources:
 *  - P.L. 119-21 section 70433 (payments after 31 Dec 2025: 2,000; indexed to
 *    inflation for calendar years after 2026, base year 2025, rounded to the
 *    nearest 100).
 *  - IRS Instructions for Forms 1099-MISC and 1099-NEC (2025 and current).
 *  - Draft IRS Publication 15 for the 2027 figure (provisional).
 *
 * MAINTENANCE: check these values every year when the IRS publishes the
 * indexed figure, and add the new year. A year after the last known one uses
 * the last known values; a year before the first uses the first.
 */

export const SETTINGS_GROUP_1099 = 'ob_1099';

export const BOX_CODES = [
  'NEC-1',
  'MISC-1',
  'MISC-2',
  'MISC-3',
  'MISC-6',
  'MISC-10',
] as const;

export type BoxCode = (typeof BOX_CODES)[number];

export const BOX_NAMES: Record<BoxCode, string> = {
  'NEC-1': '1099-NEC box 1: Nonemployee compensation',
  'MISC-1': '1099-MISC box 1: Rents',
  'MISC-2': '1099-MISC box 2: Royalties',
  'MISC-3': '1099-MISC box 3: Other income',
  'MISC-6': '1099-MISC box 6: Medical and health care payments',
  'MISC-10': '1099-MISC box 10: Gross proceeds paid to an attorney',
};

export const isBoxCode = (value: unknown): value is BoxCode =>
  typeof value === 'string' && (BOX_CODES as readonly string[]).includes(value);

interface YearThresholds {
  /** Dollar amounts as decimal strings (never floats). */
  values: Record<BoxCode, string>;
  /** True while the figure comes from a draft publication. */
  provisional: boolean;
}

/** The general NEC/MISC threshold plus the boxes with their own fixed minimum. */
const yearRow = (general: string, provisional = false): YearThresholds => ({
  provisional,
  values: {
    'NEC-1': general,
    'MISC-1': general,
    'MISC-3': general,
    'MISC-6': general,
    // Royalties have their own long-standing minimum.
    'MISC-2': '10',
    // Gross proceeds paid to an attorney stay at 600 (not indexed).
    'MISC-10': '600',
  },
});

export const THRESHOLDS_BY_YEAR: Record<number, YearThresholds> = {
  2024: yearRow('600'),
  2025: yearRow('600'),
  2026: yearRow('2000'),
  // PROVISIONAL: from the draft 2027 Publication 15. Confirm against the final
  // IRS instructions before relying on it.
  2027: yearRow('2100', true),
};

const knownYears = () =>
  Object.keys(THRESHOLDS_BY_YEAR)
    .map(Number)
    .sort((a, b) => a - b);

export const latestKnownYear = (): number => {
  const years = knownYears();
  return years[years.length - 1];
};

/** The year whose thresholds apply to `year` (nearest known year at either end). */
export const thresholdSourceYear = (year: number): number => {
  const years = knownYears();
  if (THRESHOLDS_BY_YEAR[year]) return year;
  if (year < years[0]) return years[0];
  return years.filter((y) => y <= year).pop() ?? years[years.length - 1];
};

const dollarsToMilli = (text: string): bigint => {
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole) * 1000n + BigInt((fraction + '000').slice(0, 3));
};

export const thresholdMilli = (year: number, box: BoxCode): bigint =>
  dollarsToMilli(THRESHOLDS_BY_YEAR[thresholdSourceYear(year)].values[box]);

export function thresholdsForYear(year: number) {
  const sourceYear = thresholdSourceYear(year);
  const row = THRESHOLDS_BY_YEAR[sourceYear];
  return {
    year,
    source_year: sourceYear,
    provisional: row.provisional || sourceYear !== year,
    thresholds: Object.fromEntries(
      BOX_CODES.map((b) => [b, Number(row.values[b])]),
    ) as Record<BoxCode, number>,
  };
}

/** Years the report accepts. */
export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;

export const ERRORS = {
  VENDOR_NOT_FOUND: 'VENDOR_NOT_FOUND',
  TAX_ID_INVALID: 'TAX_ID_INVALID',
  TAX_ID_TYPE_INVALID: 'TAX_ID_TYPE_INVALID',
  TAX_ID_TYPE_REQUIRED: 'TAX_ID_TYPE_REQUIRED',
  VENDOR_ID_INVALID: 'VENDOR_ID_INVALID',
  TAX_ID_ENCRYPTION_UNAVAILABLE: 'TAX_ID_ENCRYPTION_UNAVAILABLE',
  ACCOUNT_NOT_EXPENSE_TYPE: 'ACCOUNT_NOT_EXPENSE_TYPE',
  ACCOUNT_DUPLICATED: 'ACCOUNT_DUPLICATED',
  BOX_UNKNOWN: 'BOX_UNKNOWN',
  YEAR_INVALID: 'YEAR_INVALID',
  EXPORT_FULL_TAX_IDS_FORBIDDEN: 'EXPORT_FULL_TAX_IDS_FORBIDDEN',
} as const;

/** Ability (on the Vendor subject) that allows exporting full tax IDs. */
export const VENDOR_1099_EXPORT_ABILITY = 'Export1099TaxIds';
