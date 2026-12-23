/**
 * M7-3d mileage on the engine (`/api/ob/vehicles`, `/api/ob/trips`, `/api/ob/mileage-rates`,
 * `/api/ob/mileage-settings`, `/api/ob/reports/mileage-deduction`; design/m7-po-1099-mileage.md).
 * The wire is snake_case; `request` camelises responses and the engine accepts camelCase bodies.
 * Miles (2 dp) and rates (4 dp) arrive as JSON numbers and are parsed digit by digit into integers
 * (`lib/scaled.ts`); they go back as exact decimal strings, which the engine accepts. Deductions are cents.
 */
import { isFilterActive, parseBound } from '@/lib/column-filters';
import { toCents } from '@/lib/api/normalize';
import { milesWire, parseScaled, ratePerMileWire } from '@/lib/scaled';
import type {
  MileageDeductionReport,
  MileageRate,
  MileageRateInput,
  MileageSettings,
  Trip,
  TripInput,
  TripList,
  TripBillingStatus,
  TripPurposeType,
  TripQuery,
  Vehicle,
  VehicleInput,
} from '../types';
import { request } from './http';

type Num = number | string | null | undefined;

const miles = (v: Num) => parseScaled(v ?? 0, 2) ?? 0;
const rateOrNull = (v: Num) => (v === null || v === undefined || v === '' ? null : parseScaled(v, 4));
const sid = (v: number | string | null | undefined) => (v === null || v === undefined ? null : String(v));

interface RawVehicle {
  id: number;
  name: string;
  description?: string | null;
  active?: boolean | number | null;
}

const mapVehicle = (v: RawVehicle): Vehicle => ({
  id: String(v.id),
  name: v.name,
  description: v.description ?? '',
  active: v.active === undefined || v.active === null ? true : Boolean(v.active),
});

export async function listVehicles(): Promise<Vehicle[]> {
  const res = await request<{ data: RawVehicle[] }>('GET', '/api/ob/vehicles', { query: { status: 'all' } });
  return res.data.map(mapVehicle);
}

export async function saveVehicle(id: string | null, input: VehicleInput): Promise<Vehicle> {
  const body = {
    name: input.name.trim(),
    description: input.description.trim() || null,
    active: input.active,
  };
  const saved = id
    ? await request<RawVehicle>('PUT', '/api/ob/vehicles/{id}', { path: { id }, body })
    : await request<RawVehicle>('POST', '/api/ob/vehicles', { body });
  return mapVehicle(saved);
}

export async function deleteVehicle(id: string): Promise<void> {
  await request('DELETE', '/api/ob/vehicles/{id}', { path: { id } });
}

interface RawTrip {
  id: number;
  tripDate: string;
  vehicleId: number;
  vehicleName?: string | null;
  miles: Num;
  purposeType: TripPurposeType;
  purpose?: string | null;
  startPlace?: string | null;
  endPlace?: string | null;
  customerId?: number | null;
  customerName?: string | null;
  billable?: boolean | number | null;
  deduction?: Num;
  billingStatus?: TripBillingStatus | null;
  billableAmount?: Num;
  invoiceId?: number | null;
}

export const mapTrip = (t: RawTrip): Trip => ({
  id: String(t.id),
  tripDate: String(t.tripDate).slice(0, 10),
  vehicleId: String(t.vehicleId),
  vehicleName: t.vehicleName ?? '',
  miles: miles(t.miles),
  purposeType: t.purposeType,
  purpose: t.purpose ?? '',
  startPlace: t.startPlace ?? '',
  endPlace: t.endPlace ?? '',
  customerId: sid(t.customerId),
  customerName: t.customerName ?? '',
  billable: Boolean(t.billable),
  deduction: t.deduction === null || t.deduction === undefined ? null : toCents(t.deduction),
  billingStatus: t.billingStatus ?? (t.billable ? 'unbilled' : 'not_billable'),
  billableAmount:
    t.billableAmount === null || t.billableAmount === undefined ? null : toCents(t.billableAmount),
  invoiceId: sid(t.invoiceId),
});

/** The column filters as the engine reads them: bounds as plain decimals, money in dollars. */
export function tripColumnFilters(filters: TripQuery['columnFilters']): string | undefined {
  const out: Record<string, { value: string } | { from: string; to: string }> = {};
  for (const [column, f] of Object.entries(filters ?? {})) {
    if (!f || !isFilterActive(f)) continue;
    if ('value' in f) out[column] = { value: f.value.trim() };
    else {
      const bound = (text: string) => {
        if (f.kind === 'date') return /^\d{4}-\d\d-\d\d$/.test(text) ? text : '';
        const n = parseBound(f.kind, text);
        if (n === null) return '';
        // The engine takes at most 12 whole digits and 4 decimals.
        const max = 999_999_999_999;
        return String(Number(Math.max(-max, Math.min(max, f.kind === 'money' ? n / 100 : n)).toFixed(4)));
      };
      out[column] = { from: bound(f.from), to: bound(f.to) };
    }
  }
  return Object.keys(out).length ? JSON.stringify(out) : undefined;
}

export async function listTrips(query: TripQuery = {}): Promise<TripList> {
  const res = await request<{
    data: RawTrip[];
    pagination?: { page: number; pageSize: number; total: number };
  }>('GET', '/api/ob/trips', {
    query: {
      from_date: query.from || undefined,
      to_date: query.to || undefined,
      vehicle_id: query.vehicleId || undefined,
      purpose_type: query.purposeType || undefined,
      customer_id: query.customerId || undefined,
      sort: query.sort,
      direction: query.sort ? query.direction : undefined,
      column_filters: tripColumnFilters(query.columnFilters),
      page: query.page,
      page_size: query.pageSize,
    },
  });
  const rows = res.data.map(mapTrip);
  return {
    rows,
    page: res.pagination?.page ?? query.page ?? 1,
    pageSize: res.pagination?.pageSize ?? query.pageSize ?? rows.length,
    total: res.pagination?.total ?? rows.length,
  };
}

export async function getTrip(id: string): Promise<Trip> {
  return mapTrip(await request<RawTrip>('GET', '/api/ob/trips/{id}', { path: { id } }));
}

/** Request body: camelCase, miles as exact text, a customer and Billable only on a business trip. */
export const tripBody = (i: TripInput) => {
  const business = i.purposeType === 'business';
  const customerId = business && i.customerId ? Number(i.customerId) : null;
  return {
    tripDate: i.tripDate,
    vehicleId: Number(i.vehicleId),
    miles: milesWire(i.miles),
    purposeType: i.purposeType,
    purpose: i.purpose.trim() || null,
    startPlace: i.startPlace.trim() || null,
    endPlace: i.endPlace.trim() || null,
    customerId,
    billable: Boolean(customerId) && i.billable,
  };
};

export async function saveTrip(id: string | null, input: TripInput): Promise<{ id: string }> {
  const body = tripBody(input);
  const saved = id
    ? await request<RawTrip>('PUT', '/api/ob/trips/{id}', { path: { id }, body })
    : await request<RawTrip>('POST', '/api/ob/trips', { body });
  return { id: String(saved.id) };
}

export async function deleteTrip(id: string): Promise<void> {
  await request('DELETE', '/api/ob/trips/{id}', { path: { id } });
}

interface RawRate {
  id: number;
  effectiveFrom: string;
  ratePerMile: Num;
}

const mapRate = (r: RawRate): MileageRate => ({
  id: String(r.id),
  effectiveFrom: String(r.effectiveFrom).slice(0, 10),
  ratePerMile: rateOrNull(r.ratePerMile) ?? 0,
});

export async function listMileageRates(): Promise<MileageRate[]> {
  const res = await request<{ data: RawRate[] }>('GET', '/api/ob/mileage-rates');
  return res.data.map(mapRate);
}

export async function saveMileageRate(id: string | null, input: MileageRateInput): Promise<MileageRate> {
  const body = { effectiveFrom: input.effectiveFrom, ratePerMile: ratePerMileWire(input.ratePerMile) };
  const saved = id
    ? await request<RawRate>('PUT', '/api/ob/mileage-rates/{id}', { path: { id }, body })
    : await request<RawRate>('POST', '/api/ob/mileage-rates', { body });
  return mapRate(saved);
}

export async function deleteMileageRate(id: string): Promise<void> {
  await request('DELETE', '/api/ob/mileage-rates/{id}', { path: { id } });
}

interface RawSettings {
  billableRatePerMile?: Num;
  billableIncomeAccountId?: number | null;
}

const mapSettings = (r: RawSettings): MileageSettings => ({
  billableRatePerMile: rateOrNull(r.billableRatePerMile),
  billableIncomeAccountId: sid(r.billableIncomeAccountId),
});

export async function getMileageSettings(): Promise<MileageSettings> {
  return mapSettings(await request<RawSettings>('GET', '/api/ob/mileage-settings'));
}

export async function saveMileageSettings(input: MileageSettings): Promise<MileageSettings> {
  const body = {
    billableRatePerMile:
      input.billableRatePerMile === null ? null : ratePerMileWire(input.billableRatePerMile),
    billableIncomeAccountId: input.billableIncomeAccountId ? Number(input.billableIncomeAccountId) : null,
  };
  return mapSettings(await request<RawSettings>('PUT', '/api/ob/mileage-settings', { body }));
}

interface RawReport {
  fromDate: string;
  toDate: string;
  vehicles: {
    vehicleId: number;
    vehicleName?: string | null;
    businessMiles: Num;
    personalMiles: Num;
    deduction: Num;
    rows: {
      tripId: number;
      tripDate: string;
      purposeType: TripPurposeType;
      purpose?: string | null;
      miles: Num;
      ratePerMile?: Num;
      deduction: Num;
    }[];
  }[];
  total: { businessMiles: Num; personalMiles: Num; deduction: Num };
}

export async function getMileageDeduction(q: {
  from: string;
  to: string;
  vehicleId?: string;
}): Promise<MileageDeductionReport> {
  const r = await request<RawReport>('GET', '/api/ob/reports/mileage-deduction', {
    query: { from_date: q.from, to_date: q.to, vehicle_id: q.vehicleId || undefined },
  });
  return {
    fromDate: r.fromDate,
    toDate: r.toDate,
    vehicles: r.vehicles.map((v) => ({
      vehicleId: String(v.vehicleId),
      vehicleName: v.vehicleName ?? '',
      businessMiles: miles(v.businessMiles),
      personalMiles: miles(v.personalMiles),
      deduction: toCents(v.deduction),
      rows: v.rows.map((x) => ({
        tripId: String(x.tripId),
        tripDate: String(x.tripDate).slice(0, 10),
        purposeType: x.purposeType,
        purpose: x.purpose ?? '',
        miles: miles(x.miles),
        ratePerMile: rateOrNull(x.ratePerMile),
        deduction: toCents(x.deduction),
      })),
    })),
    total: {
      businessMiles: miles(r.total.businessMiles),
      personalMiles: miles(r.total.personalMiles),
      deduction: toCents(r.total.deduction),
    },
  };
}
