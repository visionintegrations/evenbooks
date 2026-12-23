// MOCK DATA. Sample vehicles, trips and mileage rates for "Explore with sample data": invented, kept in memory,
// never sent anywhere. The rules mirror the engine's (modules/ob/Mileage); the engine is the source of truth.
import type { DataSource } from '@/data/source';
import type {
  MileageRate,
  MileageSettings,
  Trip,
  TripColumn,
  TripInput,
  TripQuery,
  Vehicle,
} from '@/data/types';
import { matchesFilter, type ColumnFilter } from '@/lib/column-filters';
import { parseApiError } from '@/lib/api/errors';
import { deductionCents } from '@/lib/scaled';
import {
  BILLED_LOCKED_FIELDS,
  rateOn,
  tripBillableCents,
  tripChargeDescription,
  BILLING_LABEL,
} from '@/features/mileage/mileage-logic';
import { mockTripCharge, syncMockTripCharge } from './billable';
import { CUSTOMERS } from './fixtures/customers';

const latency = <T>(value: T, ms = 60): Promise<T> =>
  new Promise((resolve) =>
    setTimeout(() => resolve(structuredClone(value)), import.meta.env.MODE === 'test' ? 0 : ms),
  );

const fail = (type: string, payload?: unknown, status = 400) =>
  parseApiError(status, { errors: [{ type, payload }] });

type StoredTrip = Omit<
  Trip,
  'vehicleName' | 'customerName' | 'deduction' | 'billingStatus' | 'billableAmount' | 'invoiceId'
>;

const seedVehicles = (): Vehicle[] => [
  { id: 'v1', name: 'Delivery van', description: 'White cargo van', active: true },
  { id: 'v2', name: 'Owner’s car', description: '', active: true },
  { id: 'v3', name: 'Old pickup', description: 'Sold in 2025', active: false },
];

const trip = (
  t: Partial<StoredTrip> & Pick<StoredTrip, 'id' | 'tripDate' | 'vehicleId' | 'miles'>,
): StoredTrip => ({
  purposeType: 'business',
  purpose: '',
  startPlace: '',
  endPlace: '',
  customerId: null,
  billable: false,
  ...t,
});

const seedTrips = (): StoredTrip[] => [
  trip({
    id: 'tr1',
    tripDate: '2026-11-03',
    vehicleId: 'v1',
    miles: 12000,
    purpose: 'Venue walk-through',
    startPlace: 'Warehouse',
    endPlace: 'Lakeside Community Center',
    customerId: 'c02',
    billable: true,
  }),
  trip({
    id: 'tr2',
    tripDate: '2026-11-10',
    vehicleId: 'v2',
    miles: 4000,
    purposeType: 'personal',
    purpose: 'Weekend errand',
  }),
  trip({ id: 'tr3', tripDate: '2026-10-21', vehicleId: 'v1', miles: 3550, purpose: 'Supplier pickup' }),
  trip({ id: 'tr4', tripDate: '2026-06-15', vehicleId: 'v2', miles: 1825, purpose: 'Bank deposit' }),
  // Before the first rate: the list shows no deduction and the report for 2024 asks for a rate.
  trip({ id: 'tr5', tripDate: '2024-11-05', vehicleId: 'v3', miles: 2200, purpose: 'Trade show' }),
];

const seedRates = (): MileageRate[] => [
  { id: 'mr2', effectiveFrom: '2026-07-01', ratePerMile: 7250 },
  { id: 'mr1', effectiveFrom: '2025-01-01', ratePerMile: 7000 },
];

let vehicles = seedVehicles();
let trips = seedTrips();
let rates = seedRates();
let settings: MileageSettings = { billableRatePerMile: 8000, billableIncomeAccountId: null };
let seq = 100;

export function resetMileageMock() {
  vehicles = seedVehicles();
  trips = seedTrips();
  rates = seedRates();
  settings = { billableRatePerMile: 8000, billableIncomeAccountId: null };
  seq = 100;
}

const customerName = (id: string | null) =>
  id ? (CUSTOMERS.find((c) => c.id === id)?.displayName ?? '') : '';

function deductionOf(t: StoredTrip): number | null {
  if (t.purposeType !== 'business') return null;
  const rate = rateOn(rates, t.tripDate);
  return rate ? deductionCents(t.miles, rate.ratePerMile) : null;
}

const isBillable = (t: StoredTrip) => t.billable && t.purposeType === 'business' && Boolean(t.customerId);

function view(t: StoredTrip): Trip {
  const charge = mockTripCharge(t.id);
  const billed = charge?.status === 'billed';
  return {
    ...t,
    vehicleName: vehicles.find((v) => v.id === t.vehicleId)?.name ?? '',
    customerName: customerName(t.customerId),
    deduction: deductionOf(t),
    billingStatus: billed
      ? 'billed'
      : !isBillable(t)
        ? 'not_billable'
        : charge
          ? 'unbilled'
          : settings.billableRatePerMile
            ? 'not_priced'
            : 'no_rate',
    billableAmount: charge ? charge.cost : null,
    invoiceId: billed ? (charge.invoiceId ?? null) : null,
  };
}

/** M7-3d-c: the sample trip's unbilled charge follows the trip and the billable rate, as in the engine. */
function syncCharge(t: StoredTrip | null, id: string) {
  const rate = settings.billableRatePerMile;
  syncMockTripCharge(
    id,
    t && isBillable(t) && rate
      ? {
          customerId: t.customerId!,
          sourceDate: t.tripDate,
          description: tripChargeDescription(t, rate),
          cost: tripBillableCents(t.miles, rate),
        }
      : null,
  );
}

/** Locked fields a billed sample trip would change (the engine answers TRIP_BILLED). */
function billedChanges(current: StoredTrip, input: TripInput): string[] {
  const next: Record<string, unknown> = { ...input };
  const cur: Record<string, unknown> = { ...current };
  return BILLED_LOCKED_FIELDS.filter((f) => (next[f] ?? null) !== (cur[f] ?? null));
}

const newest = (a: StoredTrip, b: StoredTrip) =>
  b.tripDate.localeCompare(a.tripDate) || Number(b.id.slice(2)) - Number(a.id.slice(2));

function checkTrip(input: TripInput, current?: StoredTrip) {
  if (!(input.miles > 0)) throw fail('TRIP_MILES_INVALID');
  if (input.billable && input.purposeType !== 'business') throw fail('TRIP_PERSONAL_NOT_BILLABLE');
  if (input.billable && !input.customerId) throw fail('TRIP_BILLABLE_NEEDS_CUSTOMER');
  const vehicle = vehicles.find((v) => v.id === input.vehicleId);
  if (!vehicle) throw fail('VEHICLE_NOT_FOUND', undefined, 404);
  if (!vehicle.active && current?.vehicleId !== vehicle.id) throw fail('VEHICLE_INACTIVE');
}

/** What each trips column sorts and filters on, as the engine does (miles in miles, money in cents). */
const COLUMN: Record<TripColumn, (t: Trip) => string | number | null> = {
  date: (t) => t.tripDate,
  vehicle: (t) => t.vehicleName,
  purposeType: (t) => t.purposeType,
  miles: (t) => t.miles / 100,
  purpose: (t) => t.purpose,
  customer: (t) => t.customerName,
  billing: (t) => t.billingStatus,
  deduction: (t) => t.deduction,
};

function columnView(rows: Trip[], { columnFilters, sort, direction }: TripQuery): Trip[] {
  const filters = Object.entries(columnFilters ?? {}) as [TripColumn, ColumnFilter][];
  const out = rows.filter((t) => filters.every(([column, f]) => matchesFilter(f, COLUMN[column](t))));
  if (!sort) return out;
  const value = (t: Trip) => (sort === 'billing' ? BILLING_LABEL[t.billingStatus] : (COLUMN[sort](t) ?? ''));
  return out.sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return direction === 'desc' ? -order : order;
  });
}

export const mileageMock: Pick<
  DataSource,
  | 'vehicles'
  | 'saveVehicle'
  | 'deleteVehicle'
  | 'trips'
  | 'trip'
  | 'saveTrip'
  | 'deleteTrip'
  | 'mileageRates'
  | 'saveMileageRate'
  | 'deleteMileageRate'
  | 'mileageSettings'
  | 'saveMileageSettings'
  | 'mileageDeduction'
> = {
  vehicles: () => latency([...vehicles].sort((a, b) => a.name.localeCompare(b.name))),
  saveVehicle: async (id, input) => {
    if (!input.name.trim()) throw fail('VEHICLE_NAME_REQUIRED');
    const next: Vehicle = {
      id: id ?? `v${++seq}`,
      name: input.name.trim(),
      description: input.description.trim(),
      active: input.active,
    };
    if (id) {
      if (!vehicles.some((v) => v.id === id)) throw fail('VEHICLE_NOT_FOUND', undefined, 404);
      vehicles = vehicles.map((v) => (v.id === id ? next : v));
    } else vehicles = [...vehicles, next];
    return latency(next);
  },
  deleteVehicle: async (id) => {
    if (trips.some((t) => t.vehicleId === id)) throw fail('VEHICLE_IN_USE');
    vehicles = vehicles.filter((v) => v.id !== id);
    await latency(null);
  },
  trips: async (query = {}) => {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 100;
    const all = trips
      .filter(
        (t) =>
          (!query.from || t.tripDate >= query.from) &&
          (!query.to || t.tripDate <= query.to) &&
          (!query.vehicleId || t.vehicleId === query.vehicleId) &&
          (!query.purposeType || t.purposeType === query.purposeType) &&
          (!query.customerId || t.customerId === query.customerId),
      )
      .sort(newest)
      .map(view);
    const shown = columnView(all, query);
    const rows = shown.slice((page - 1) * pageSize, page * pageSize);
    return latency({ rows, page, pageSize, total: shown.length });
  },
  trip: async (id) => {
    const t = trips.find((x) => x.id === id);
    if (!t) throw fail('TRIP_NOT_FOUND', undefined, 404);
    return latency(view(t));
  },
  saveTrip: async (id, input) => {
    const current = id ? trips.find((t) => t.id === id) : undefined;
    if (id && !current) throw fail('TRIP_NOT_FOUND', undefined, 404);
    checkTrip(input, current);
    const billedCharge = id ? mockTripCharge(id) : undefined;
    if (current && billedCharge?.status === 'billed') {
      const fields = billedChanges(current, input);
      if (fields.length) throw fail('TRIP_BILLED', { fields, invoiceId: billedCharge.invoiceId });
    }
    const next: StoredTrip = {
      id: id ?? `tr${++seq}`,
      tripDate: input.tripDate,
      vehicleId: input.vehicleId,
      miles: input.miles,
      purposeType: input.purposeType,
      purpose: input.purpose.trim(),
      startPlace: input.startPlace.trim(),
      endPlace: input.endPlace.trim(),
      customerId: input.customerId,
      billable: input.billable,
    };
    trips = id ? trips.map((t) => (t.id === id ? next : t)) : [...trips, next];
    syncCharge(next, next.id);
    return latency({ id: next.id });
  },
  deleteTrip: async (id) => {
    if (!trips.some((t) => t.id === id)) throw fail('TRIP_NOT_FOUND', undefined, 404);
    if (mockTripCharge(id)?.status === 'billed') throw fail('TRIP_BILLED', { fields: [] });
    syncCharge(null, id);
    trips = trips.filter((t) => t.id !== id);
    await latency(null);
  },
  mileageRates: () => latency([...rates].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))),
  saveMileageRate: async (id, input) => {
    if (!(input.ratePerMile > 0)) throw fail('MILEAGE_RATE_INVALID');
    if (rates.some((r) => r.effectiveFrom === input.effectiveFrom && r.id !== id))
      throw fail('MILEAGE_RATE_DUPLICATE_DATE');
    const next: MileageRate = { id: id ?? `mr${++seq}`, ...input };
    rates = id ? rates.map((r) => (r.id === id ? next : r)) : [...rates, next];
    return latency(next);
  },
  deleteMileageRate: async (id) => {
    rates = rates.filter((r) => r.id !== id);
    await latency(null);
  },
  mileageSettings: () => latency(settings),
  saveMileageSettings: async (input) => {
    settings = { ...input };
    // Unbilled sample trip charges follow the billable rate; billed ones keep their amount.
    trips.forEach((t) => syncCharge(t, t.id));
    return latency(settings);
  },
  mileageDeduction: async ({ from, to, vehicleId }) => {
    if (to < from) throw fail('MILEAGE_DATES_INVALID');
    const inRange = trips
      .filter((t) => t.tripDate >= from && t.tripDate <= to && (!vehicleId || t.vehicleId === vehicleId))
      .sort((a, b) => a.tripDate.localeCompare(b.tripDate) || a.id.localeCompare(b.id));
    const missing = [
      ...new Set(
        inRange
          .filter((t) => t.purposeType === 'business' && !rateOn(rates, t.tripDate))
          .map((t) => t.tripDate),
      ),
    ].sort();
    if (missing.length) throw fail('MILEAGE_RATE_MISSING', { dates: missing });
    const groups = new Map<
      string,
      { businessMiles: number; personalMiles: number; deduction: number; rows: Trip[] }
    >();
    const total = { businessMiles: 0, personalMiles: 0, deduction: 0 };
    for (const t of inRange) {
      const g = groups.get(t.vehicleId) ?? { businessMiles: 0, personalMiles: 0, deduction: 0, rows: [] };
      groups.set(t.vehicleId, g);
      const d = deductionOf(t) ?? 0;
      if (t.purposeType === 'business') {
        g.businessMiles += t.miles;
        total.businessMiles += t.miles;
      } else {
        g.personalMiles += t.miles;
        total.personalMiles += t.miles;
      }
      g.deduction += d;
      total.deduction += d;
      g.rows.push(view(t));
    }
    return latency({
      fromDate: from,
      toDate: to,
      vehicles: [...groups.entries()]
        .map(([id, g]) => ({
          vehicleId: id,
          vehicleName: vehicles.find((v) => v.id === id)?.name ?? '',
          businessMiles: g.businessMiles,
          personalMiles: g.personalMiles,
          deduction: g.deduction,
          rows: g.rows.map((t) => ({
            tripId: t.id,
            tripDate: t.tripDate,
            purposeType: t.purposeType,
            purpose: t.purpose,
            miles: t.miles,
            ratePerMile:
              t.purposeType === 'business' ? (rateOn(rates, t.tripDate)?.ratePerMile ?? null) : null,
            deduction: t.deduction ?? 0,
          })),
        }))
        .sort((a, b) => a.vehicleName.localeCompare(b.vehicleName)),
      total,
    });
  },
};
