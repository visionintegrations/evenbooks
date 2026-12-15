/**
 * Evenbooks M7-3d-c: pure rules for billable trips. A billable business trip with a customer
 * becomes one M7-3b charge (`source_type = 'trip'`, line 1) priced at miles × the billable
 * mileage rate. See docs/evenbooks/design/m7-po-1099-mileage.md, "3d-c design (built)".
 *
 * Exact integers: miles in hundredths, the rate in ten-thousandths, money in cents.
 */
import {
  DesiredCharge,
  isIncomeAccountType,
} from '@/modules/ob/Billables/Billables.utils';
import {
  MileageError,
  mileageError,
  formatScaled,
  isoDate,
  parseScaled,
  tripDeductionCents,
} from './mileage.utils';

export const TRIP_SOURCE_TYPE = 'trip' as const;
export const TRIP_SOURCE_LINE_INDEX = 1;

export type TripBillingStatus =
  | 'not_billable'
  | 'no_rate'
  | 'not_priced'
  | 'unbilled'
  | 'billed';

export interface TripForBilling {
  id: number;
  tripDate: string | Date;
  vehicleId: number;
  miles: string | number;
  purposeType: string;
  purpose?: string | null;
  startPlace?: string | null;
  endPlace?: string | null;
  customerId?: number | null;
  billable: boolean | number;
}

/** The mileage billable income account must exist and be an income or other-income account. */
export function assertMileageIncomeAccount(
  account: { accountType?: string | null } | null | undefined,
) {
  if (!account || !isIncomeAccountType(account.accountType)) {
    throw mileageError(MileageError.MILEAGE_ACCOUNT_INVALID);
  }
}

/** Cost of a trip charge in cents: miles × rate, rounded half up (same rule as the deduction). */
export const tripChargeCostCents = (milesCenti: bigint, rate: bigint) =>
  tripDeductionCents(milesCenti, rate);

/** A decimal string without trailing fraction zeros, keeping at least `minScale` digits. */
const trimScaled = (value: bigint, scale: number, minScale: number) => {
  const text = formatScaled(value, scale);
  const [whole, fraction = ''] = text.split('.');
  let f = fraction.replace(/0+$/, '');
  if (f.length < minScale) f = f.padEnd(minScale, '0');
  return f ? `${whole}.${f}` : whole;
};

const isBillable = (t: TripForBilling) =>
  Boolean(Number(t.billable)) &&
  t.purposeType === 'business' &&
  Boolean(t.customerId);

/** The invoice line text for a trip charge. */
export function tripChargeDescription(t: TripForBilling, rate: bigint) {
  const miles = trimScaled(parseScaled(String(t.miles), 2)!, 2, 0);
  const base = `Mileage ${isoDate(t.tripDate)}: ${miles} mi at ${trimScaled(rate, 4, 2)}/mi`;
  const purpose = (t.purpose || '').trim();
  return purpose ? `${base}, ${purpose}` : base;
}

/**
 * The unbilled charge a trip should have, or null: it must be a billable business trip with
 * a customer, and the company must have a billable mileage rate.
 */
export function desiredTripCharge(
  t: TripForBilling,
  rate: bigint | null,
  currencyCode: string,
): DesiredCharge | null {
  if (!isBillable(t) || rate === null || rate <= 0n) return null;
  const cents = tripChargeCostCents(parseScaled(String(t.miles), 2)!, rate);
  return {
    sourceType: TRIP_SOURCE_TYPE,
    sourceId: Number(t.id),
    sourceLineIndex: TRIP_SOURCE_LINE_INDEX,
    customerId: Number(t.customerId),
    projectId: null,
    description: tripChargeDescription(t, rate),
    // Cents as a JS number of dollars: exact for any DECIMAL(13,3) amount the column holds.
    costAmount: Number(formatScaled(cents, 2)),
    currencyCode,
  };
}

/** Fields of a billed trip that may not change (purpose and places stay editable). */
export function tripBilledChanges(
  current: TripForBilling,
  next: Omit<TripForBilling, 'id'>,
): string[] {
  const out: string[] = [];
  if (isoDate(current.tripDate) !== isoDate(next.tripDate)) {
    out.push('tripDate');
  }
  if (Number(current.vehicleId) !== Number(next.vehicleId)) {
    out.push('vehicleId');
  }
  if (
    parseScaled(String(current.miles), 2) !== parseScaled(String(next.miles), 2)
  ) {
    out.push('miles');
  }
  if (current.purposeType !== next.purposeType) out.push('purposeType');
  if (Number(current.customerId || 0) !== Number(next.customerId || 0)) {
    out.push('customerId');
  }
  if (Boolean(Number(current.billable)) !== Boolean(Number(next.billable))) {
    out.push('billable');
  }
  return out;
}

/** The trip's billing state, read from its charge (if any) and whether a rate is set. */
export function tripBillingStatus(
  t: TripForBilling,
  charge: { status: string } | null | undefined,
  rateSet: boolean,
): TripBillingStatus {
  if (charge?.status === 'billed') return 'billed';
  if (!isBillable(t)) return 'not_billable';
  if (charge) return 'unbilled';
  // A billable trip saved before 3d-c has no charge until the trip or the billable rate is
  // saved again. Reads never write the charge.
  return rateSet ? 'not_priced' : 'no_rate';
}
