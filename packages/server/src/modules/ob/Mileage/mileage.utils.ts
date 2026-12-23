/**
 * Evenbooks M7-3d: pure rules for mileage (vehicles, trips, standard rates, deduction).
 * See docs/evenbooks/design/m7-po-1099-mileage.md, section "M7-3d Mileage".
 *
 * Money and miles are exact decimals: miles are hundredths (DECIMAL(10,2)), rates are
 * ten-thousandths (DECIMAL(13,4)), and amounts are cents. No float multiplication.
 */
import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';

export type PurposeType = 'business' | 'personal';
export const PURPOSE_TYPES: PurposeType[] = ['business', 'personal'];

export enum MileageError {
  TRIP_NOT_FOUND = 'TRIP_NOT_FOUND',
  TRIP_FILTER_INVALID = 'TRIP_FILTER_INVALID',
  /** 3d-c: the trip's charge is on an invoice; billing fields and delete are locked. */
  TRIP_BILLED = 'TRIP_BILLED',
  TRIP_MILES_INVALID = 'TRIP_MILES_INVALID',
  TRIP_BILLABLE_NEEDS_CUSTOMER = 'TRIP_BILLABLE_NEEDS_CUSTOMER',
  TRIP_PERSONAL_NOT_BILLABLE = 'TRIP_PERSONAL_NOT_BILLABLE',
  TRIP_CUSTOMER_NOT_FOUND = 'TRIP_CUSTOMER_NOT_FOUND',
  MILEAGE_RATE_MISSING = 'MILEAGE_RATE_MISSING',
  MILEAGE_RATE_NOT_FOUND = 'MILEAGE_RATE_NOT_FOUND',
  MILEAGE_RATE_INVALID = 'MILEAGE_RATE_INVALID',
  MILEAGE_RATE_DUPLICATE_DATE = 'MILEAGE_RATE_DUPLICATE_DATE',
  MILEAGE_ACCOUNT_INVALID = 'MILEAGE_ACCOUNT_INVALID',
  MILEAGE_DATES_INVALID = 'MILEAGE_DATES_INVALID',
  VEHICLE_NOT_FOUND = 'VEHICLE_NOT_FOUND',
  VEHICLE_NAME_REQUIRED = 'VEHICLE_NAME_REQUIRED',
  VEHICLE_INACTIVE = 'VEHICLE_INACTIVE',
  VEHICLE_IN_USE = 'VEHICLE_IN_USE',
  CUSTOMER_HAS_TRIPS = 'CUSTOMER_HAS_TRIPS',
}

const MESSAGES: Record<MileageError, string> = {
  TRIP_NOT_FOUND: 'The trip was not found.',
  TRIP_FILTER_INVALID: 'A column filter is not valid.',
  TRIP_BILLED:
    'The trip is on an invoice. Void or edit that invoice before changing the trip.',
  TRIP_MILES_INVALID:
    'Miles must be more than 0, with at most 2 decimal places.',
  TRIP_BILLABLE_NEEDS_CUSTOMER: 'Choose a customer to bill this trip to.',
  TRIP_PERSONAL_NOT_BILLABLE:
    'Only business trips can be billed to a customer.',
  TRIP_CUSTOMER_NOT_FOUND: 'The customer was not found.',
  MILEAGE_RATE_MISSING:
    'No mileage rate covers some trip dates. Add a rate that starts on or before them.',
  MILEAGE_RATE_NOT_FOUND: 'The mileage rate was not found.',
  MILEAGE_RATE_INVALID:
    'The rate per mile must be more than 0, with at most 4 decimal places.',
  MILEAGE_RATE_DUPLICATE_DATE: 'Another mileage rate starts on that date.',
  MILEAGE_ACCOUNT_INVALID: 'Choose an income or other income account.',
  MILEAGE_DATES_INVALID: 'The end date must be on or after the start date.',
  VEHICLE_NOT_FOUND: 'The vehicle was not found.',
  VEHICLE_NAME_REQUIRED: 'Enter a vehicle name.',
  VEHICLE_INACTIVE:
    'The vehicle is inactive. Make it active again to log trips with it.',
  VEHICLE_IN_USE:
    'The vehicle has trips, so it cannot be deleted. Make it inactive instead.',
  CUSTOMER_HAS_TRIPS:
    'Trips are linked to this customer. Remove the customer from those trips, or make the customer inactive.',
};

const NOT_FOUND = [
  MileageError.TRIP_NOT_FOUND,
  MileageError.MILEAGE_RATE_NOT_FOUND,
  MileageError.VEHICLE_NOT_FOUND,
];

export function mileageError(type: MileageError, payload?: unknown) {
  return new ServiceError(
    type,
    MESSAGES[type],
    payload,
    NOT_FOUND.includes(type) ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST,
  );
}

/* ----------------------------- exact decimals ----------------------------- */

/**
 * Parses a non-negative decimal with at most `scale` fraction digits into an integer of
 * that scale (e.g. scale 2: "120.5" → 12050n). Returns null when the text is not such a
 * decimal (too many digits are refused, never rounded away).
 */
export function parseScaled(value: unknown, scale: number): bigint | null {
  if (value === null || value === undefined) return null;
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
    if (/e/i.test(text)) return null;
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return null;
  }
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return null;
  const fraction = (match[2] || '').replace(/0+$/, '');
  if (fraction.length > scale) return null;
  return (
    BigInt(match[1]) * 10n ** BigInt(scale) +
    BigInt((fraction + '0'.repeat(scale)).slice(0, scale) || '0')
  );
}

/** Formats a scaled integer as a plain decimal string ("12050n, 2" → "120.50"). */
export function formatScaled(value: bigint, scale: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(scale);
  const whole = abs / base;
  const fraction = String(abs % base).padStart(scale, '0');
  return `${negative ? '-' : ''}${whole}${scale ? `.${fraction}` : ''}`;
}

/** A scaled integer as a JSON number (for wire values such as 84 or 0.7). */
export const scaledToNumber = (value: bigint, scale: number): number =>
  Number(formatScaled(value, scale));

/** DECIMAL(10,2): at most 8 whole digits. */
export const MAX_MILES_CENTI = 9_999_999_999n;
/** DECIMAL(13,4): at most 9 whole digits. */
export const MAX_RATE_TENTH_MILLI = 9_999_999_999_999n;

/** Miles of a trip in hundredths, or TRIP_MILES_INVALID (must be > 0, ≤ 2 dp, fits the column). */
export function parseMiles(value: unknown): bigint {
  const centi = parseScaled(value, 2);
  if (centi === null || centi <= 0n || centi > MAX_MILES_CENTI) {
    throw mileageError(MileageError.TRIP_MILES_INVALID);
  }
  return centi;
}

/** A rate per mile in ten-thousandths, or MILEAGE_RATE_INVALID (must be > 0, ≤ 4 dp). */
export function parseRate(value: unknown): bigint {
  const rate = parseScaled(value, 4);
  if (rate === null || rate <= 0n || rate > MAX_RATE_TENTH_MILLI) {
    throw mileageError(MileageError.MILEAGE_RATE_INVALID);
  }
  return rate;
}

/**
 * Deduction of one trip in cents: miles × rate rounded half up to 2 decimals.
 * miles are hundredths and the rate is ten-thousandths, so the product has 6 decimals.
 * Rounding is per trip; the report total is the sum of the rounded trip amounts.
 */
export function tripDeductionCents(milesCenti: bigint, rate: bigint): bigint {
  const product = milesCenti * rate; // scale 6
  return (product + 5_000n) / 10_000n; // to scale 2, half up (non-negative)
}

/* ------------------------------- rates ------------------------------------ */

export interface MileageRateRow {
  effectiveFrom: string | Date;
  ratePerMile: string | number;
}

/** A DATE column value as YYYY-MM-DD without timezone shifts. */
export const isoDate = (v: string | Date): string =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
    : String(v).slice(0, 10);

/** The rate in force on `date`: the latest row whose effective_from ≤ date, or null. */
export function rateInForce(
  rates: MileageRateRow[],
  date: string | Date,
): MileageRateRow | null {
  const day = isoDate(date);
  let best: MileageRateRow | null = null;
  for (const row of rates) {
    const from = isoDate(row.effectiveFrom);
    if (from > day) continue;
    if (!best || from > isoDate(best.effectiveFrom)) best = row;
  }
  return best;
}

/** Sorted distinct dates of business trips that no rate covers. */
export function datesWithoutRate(
  rates: MileageRateRow[],
  trips: Array<{ tripDate: string | Date; purposeType: string }>,
): string[] {
  const missing = new Set<string>();
  for (const t of trips) {
    if (t.purposeType !== 'business') continue;
    if (!rateInForce(rates, t.tripDate)) missing.add(isoDate(t.tripDate));
  }
  return [...missing].sort();
}

/* ------------------------------ trip rules -------------------------------- */

export interface TripRuleInput {
  purposeType: string;
  billable?: boolean | null;
  customerId?: number | null;
}

/** A personal trip is never billable; a billable trip needs a customer. */
export function assertTripBillingRules(t: TripRuleInput) {
  if (t.billable && t.purposeType !== 'business') {
    throw mileageError(MileageError.TRIP_PERSONAL_NOT_BILLABLE);
  }
  if (t.billable && !t.customerId) {
    throw mileageError(MileageError.TRIP_BILLABLE_NEEDS_CUSTOMER);
  }
}
