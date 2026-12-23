/**
 * Pure rules for the mileage screens (M7-3d-b; design/m7-po-1099-mileage.md): trip and vehicle form checks, the
 * request input built from form text, the rate table rules and role abilities. Miles and rates stay exact
 * integers (lib/scaled.ts); nothing here does float maths on them.
 */
import { ApiError } from '@/lib/api/errors';
import { settingsAccess, type Can } from '@/lib/permissions';
import { deductionCents, formatScaled, milesInputText, parseScaled } from '@/lib/scaled';
import type {
  MileageRate,
  MileageRateInput,
  MileageSettings,
  Trip,
  TripBillingStatus,
  TripInput,
  TripPurposeType,
  Vehicle,
  VehicleInput,
} from '@/data/types';

export const PURPOSE_LABEL: Record<TripPurposeType, string> = {
  business: 'Business',
  personal: 'Personal',
};

/** Trips shown per page (the engine allows up to 500). */
export const TRIPS_PAGE_SIZE = 50;

/** What the role may do (engine subject `Mileage`; settings edits need the accounting settings permission). */
export function mileageAbilities(can: Can) {
  return {
    view: can('Mileage', 'View'),
    manage: can('Mileage', 'Manage'),
    editSettings: settingsAccess(can).accounting,
  };
}

/* --------------------------------- trips ---------------------------------- */

/** Trip form text, in the form's field order. */
export interface TripValues {
  tripDate: string;
  vehicleId: string;
  purposeType: TripPurposeType;
  miles: string;
  purpose: string;
  customerId: string;
  billable: boolean;
  startPlace: string;
  endPlace: string;
}

export type TripErrors = Partial<Record<keyof TripValues, string>>;

export const tripValues = (t: Trip | null | undefined, today: string, vehicleId = ''): TripValues => ({
  tripDate: t?.tripDate ?? today,
  vehicleId: t?.vehicleId ?? vehicleId,
  purposeType: t?.purposeType ?? 'business',
  miles: milesInputText(t?.miles),
  purpose: t?.purpose ?? '',
  customerId: t?.customerId ?? '',
  billable: t?.billable ?? false,
  startPlace: t?.startPlace ?? '',
  endPlace: t?.endPlace ?? '',
});

/** The Billable box shows only for a business trip that names a customer. */
export const showBillable = (v: Pick<TripValues, 'purposeType' | 'customerId'>) =>
  v.purposeType === 'business' && Boolean(v.customerId);

/** Field problems before calling the engine. */
export function tripFormErrors(v: TripValues): TripErrors {
  const e: TripErrors = {};
  if (!/^\d{4}-\d\d-\d\d$/.test(v.tripDate)) e.tripDate = 'Enter the trip date.';
  if (!v.vehicleId) e.vehicleId = 'Choose a vehicle.';
  const miles = parseScaled(v.miles, 2);
  if (!v.miles.trim()) e.miles = 'Enter the miles driven.';
  else if (miles === null || miles <= 0) e.miles = 'Enter miles above 0, with up to 2 decimal places.';
  return e;
}

/** Form text → request input. Customer and Billable are dropped for a personal trip; Billable needs a customer. */
export function tripInput(v: TripValues): TripInput {
  const business = v.purposeType === 'business';
  const customerId = business && v.customerId ? v.customerId : null;
  return {
    tripDate: v.tripDate,
    vehicleId: v.vehicleId,
    miles: parseScaled(v.miles, 2) ?? 0,
    purposeType: v.purposeType,
    purpose: v.purpose,
    startPlace: v.startPlace,
    endPlace: v.endPlace,
    customerId,
    billable: Boolean(customerId) && v.billable,
  };
}

/** Vehicles the trip form offers: active ones, plus the trip's own vehicle even if inactive. */
export const vehicleChoices = (vehicles: Vehicle[], keep: string) =>
  vehicles.filter((x) => x.active || x.id === keep).sort((a, b) => a.name.localeCompare(b.name));

/** Why a business trip shows no deduction (no rate covers its date). */
export const NO_RATE_HINT = 'No mileage rate covers this date. Add one in Settings, Expenses, Mileage.';

/* -------------------------------- vehicles -------------------------------- */

export function vehicleFormErrors(v: VehicleInput): Partial<Record<keyof VehicleInput, string>> {
  return v.name.trim() ? {} : { name: 'Enter a name for the vehicle.' };
}

/* ---------------------------------- rates --------------------------------- */

/** One row of the rate table editor (no id: a new rate). */
export interface RateRow {
  id?: string;
  effectiveFrom: string;
  ratePerMile: string;
}

export interface RateChanges {
  creates: MileageRateInput[];
  updates: (MileageRateInput & { id: string })[];
  deletes: string[];
}

/**
 * Checks the edited rate table and works out what to send. Errors are keyed `date-<i>` / `rate-<i>` by row.
 * Each rate needs a start date (unique in the table) and a rate above 0 with up to 4 decimals, kept exact.
 * Fully blank new rows are ignored; unchanged rows are not sent.
 */
export function rateTableChanges(
  original: MileageRate[],
  rows: RateRow[],
): { errors: Record<string, string>; changes: RateChanges } {
  const errors: Record<string, string> = {};
  const changes: RateChanges = { creates: [], updates: [], deletes: [] };
  const seen = new Map<string, number>();
  rows.forEach((row, i) => {
    if (!row.id && !row.effectiveFrom.trim() && !row.ratePerMile.trim()) return;
    if (!/^\d{4}-\d\d-\d\d$/.test(row.effectiveFrom)) errors[`date-${i}`] = 'Enter the date the rate starts.';
    else if (seen.has(row.effectiveFrom)) errors[`date-${i}`] = 'Another rate starts on this date.';
    else seen.set(row.effectiveFrom, i);
    const rate = parseScaled(row.ratePerMile, 4);
    if (!row.ratePerMile.trim()) errors[`rate-${i}`] = 'Enter the rate per mile.';
    else if (rate === null || rate <= 0)
      errors[`rate-${i}`] = 'Enter a rate above 0, with up to 4 decimal places.';
    if (rate === null || rate <= 0 || errors[`date-${i}`]) return;
    const input = { effectiveFrom: row.effectiveFrom, ratePerMile: rate };
    const before = row.id ? original.find((r) => r.id === row.id) : undefined;
    if (!before) changes.creates.push(input);
    else if (before.effectiveFrom !== input.effectiveFrom || before.ratePerMile !== input.ratePerMile)
      changes.updates.push({ id: before.id, ...input });
  });
  const kept = new Set(rows.map((r) => r.id).filter(Boolean));
  changes.deletes = original.filter((r) => !kept.has(r.id)).map((r) => r.id);
  return { errors, changes };
}

/** The rate in force on a date: the latest one starting on or before it. */
export function rateOn(rates: MileageRate[], date: string): MileageRate | null {
  let best: MileageRate | null = null;
  for (const r of rates) {
    if (r.effectiveFrom > date) continue;
    if (!best || r.effectiveFrom > best.effectiveFrom) best = r;
  }
  return best;
}

/* -------------------------------- settings -------------------------------- */

export interface SettingsValues {
  billableRatePerMile: string;
  billableIncomeAccountId: string;
}

/** Settings form text → the saved settings, or field errors. A blank rate clears it. */
export function settingsInput(
  v: SettingsValues,
): { input: MileageSettings; errors?: undefined } | { input?: undefined; errors: Record<string, string> } {
  const text = v.billableRatePerMile.trim();
  const rate = text ? parseScaled(text, 4) : null;
  if (text && (rate === null || rate <= 0)) {
    return { errors: { billableRatePerMile: 'Enter a rate above 0, with up to 4 decimal places.' } };
  }
  return { input: { billableRatePerMile: rate, billableIncomeAccountId: v.billableIncomeAccountId || null } };
}

/* --------------------------------- report --------------------------------- */

/** Dates with no rate, from a MILEAGE_RATE_MISSING error; null for any other error. */
export function missingRateDates(err: unknown): string[] | null {
  if (!(err instanceof ApiError) || !err.codes.includes('MILEAGE_RATE_MISSING')) return null;
  const payload = err.payloads.MILEAGE_RATE_MISSING as { dates?: unknown } | undefined;
  return Array.isArray(payload?.dates) ? payload.dates.map(String) : [];
}

/* ---------------------------- billable trips (M7-3d-c) ---------------------------- */

/** Trips list "Billing" column text (empty for a trip that is not billable). */
export const BILLING_LABEL: Record<TripBillingStatus, string> = {
  not_billable: '',
  no_rate: 'No billable rate',
  not_priced: 'Not ready to bill',
  unbilled: 'Not yet billed',
  billed: 'Billed',
};

export const NO_BILLABLE_RATE_HINT =
  'Set a billable rate per mile in Settings, Expenses, Mileage so this trip can go on an invoice.';

export const NOT_PRICED_HINT =
  'Save this trip again, or save the billable rate per mile, so it can be added to an invoice.';

export const BILLED_TRIP_NOTICE =
  'This trip is on an invoice, so its date, vehicle, miles, type, customer and Billable box are fixed. ' +
  'You can still change the purpose and places. Void the invoice to change the rest.';

/** Fields of the trip form that a billed trip keeps (the engine refuses changes with TRIP_BILLED). */
export const BILLED_LOCKED_FIELDS: (keyof TripValues)[] = [
  'tripDate',
  'vehicleId',
  'purposeType',
  'miles',
  'customerId',
  'billable',
];

export const isTripBilled = (t: Pick<Trip, 'billingStatus'> | null | undefined) =>
  t?.billingStatus === 'billed';

/** Billed amount of a trip in cents: miles × billable rate, rounded half up per trip (same as the engine). */
export const tripBillableCents = (miles: number, rate: number) => deductionCents(miles, rate);

/** The invoice line text the engine writes for a trip charge. */
export function tripChargeDescription(t: Pick<Trip, 'tripDate' | 'miles' | 'purpose'>, rate: number): string {
  const base = `Mileage ${t.tripDate}: ${formatScaled(t.miles, 2, 0)} mi at ${formatScaled(rate, 4, 2)}/mi`;
  return t.purpose.trim() ? `${base}, ${t.purpose.trim()}` : base;
}
