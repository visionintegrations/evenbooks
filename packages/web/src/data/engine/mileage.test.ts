import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { missingRateDates } from '@/features/mileage/mileage-logic';
import { engineSource } from './index';

const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;

describe('mileage on the engine', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the column sort and filters for the engine to apply to every trip', async () => {
    const calls = stubEngine(() => ({ body: { data: [] } }));
    await engineSource.trips({
      sort: 'miles',
      direction: 'desc',
      columnFilters: {
        purpose: { kind: 'text', value: ' visit ' },
        miles: { kind: 'number', from: '1,000', to: 'abc' },
        deduction: { kind: 'money', from: '12.5', to: '' },
        date: { kind: 'date', from: '2026-01-01', to: '' },
        customer: { kind: 'text', value: '  ' },
      },
      page: 1,
    });
    const params = new URLSearchParams(calls[0]!.search);
    expect(params.get('sort')).toBe('miles');
    expect(params.get('direction')).toBe('desc');
    expect(JSON.parse(params.get('column_filters')!)).toEqual({
      purpose: { value: 'visit' },
      miles: { from: '1000', to: '' },
      deduction: { from: '12.5', to: '' },
      date: { from: '2026-01-01', to: '' },
    });
    await engineSource.trips({ direction: 'asc', columnFilters: {} });
    expect(calls[1]!.search).toBe('');
  });

  it('lists trips with filters and paging, mapping snake_case, miles and deductions', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'GET /api/ob/trips'
        ? {
            body: {
              data: [
                {
                  id: 7,
                  trip_date: '2026-03-01',
                  vehicle_id: 2,
                  vehicle_name: 'Van',
                  miles: 120.5,
                  purpose_type: 'business',
                  purpose: 'Site visit',
                  start_place: null,
                  end_place: 'Client',
                  customer_id: 9,
                  customer_name: 'Maple Street Bakery',
                  billable: true,
                  deduction: 84.35,
                  billing_status: 'billed',
                  billable_charge_id: 31,
                  billable_amount: 96.4,
                  invoice_id: 77,
                },
                {
                  id: 6,
                  trip_date: '2024-01-01',
                  vehicle_id: 2,
                  vehicle_name: 'Van',
                  miles: 10,
                  purpose_type: 'business',
                  customer_id: null,
                  billable: false,
                  deduction: null,
                },
                {
                  id: 8,
                  trip_date: '2024-01-02',
                  vehicle_id: 2,
                  vehicle_name: 'Van',
                  miles: 20,
                  purpose_type: 'business',
                  customer_id: 9,
                  billable: true,
                  deduction: 14,
                  billing_status: 'not_priced',
                  billable_charge_id: null,
                  billable_amount: null,
                  invoice_id: null,
                },
              ],
              pagination: { page: 2, page_size: 50, total: 52 },
            },
          }
        : undefined,
    );
    const list = await engineSource.trips({
      from: '2026-01-01',
      vehicleId: '2',
      purposeType: 'business',
      page: 2,
      pageSize: 50,
    });
    expect(calls[0]!.search).toBe(
      '?from_date=2026-01-01&vehicle_id=2&purpose_type=business&page=2&page_size=50',
    );
    expect(list.page).toBe(2);
    expect(list.pageSize).toBe(50);
    expect(list.total).toBe(52);
    expect(list.rows[0]).toEqual({
      id: '7',
      tripDate: '2026-03-01',
      vehicleId: '2',
      vehicleName: 'Van',
      miles: 12050,
      purposeType: 'business',
      purpose: 'Site visit',
      startPlace: '',
      endPlace: 'Client',
      customerId: '9',
      customerName: 'Maple Street Bakery',
      billable: true,
      deduction: 8435,
      billingStatus: 'billed',
      billableAmount: 9640,
      invoiceId: '77',
    });
    // An engine without 3d-c fields: derived from the Billable flag.
    expect(list.rows[1]).toMatchObject({
      customerId: null,
      deduction: null,
      miles: 1000,
      billingStatus: 'not_billable',
      billableAmount: null,
      invoiceId: null,
    });
    // A billable trip saved before billing existed has no charge yet (M7-3d-c).
    expect(list.rows[2]).toMatchObject({
      billingStatus: 'not_priced',
      billableAmount: null,
      invoiceId: null,
    });
  });

  it('saves a trip with exact decimal miles and no customer on a personal trip', async () => {
    const calls = stubEngine((req) =>
      pathOf(req) === 'POST /api/ob/trips' || pathOf(req) === 'PUT /api/ob/trips/3'
        ? { body: { id: 3 } }
        : undefined,
    );
    await engineSource.saveTrip(null, {
      tripDate: '2026-03-01',
      vehicleId: '2',
      miles: 12050,
      purposeType: 'business',
      purpose: ' Site visit ',
      startPlace: '',
      endPlace: 'Client',
      customerId: '9',
      billable: true,
    });
    expect(calls[0]!.body).toEqual({
      tripDate: '2026-03-01',
      vehicleId: 2,
      miles: '120.50',
      purposeType: 'business',
      purpose: 'Site visit',
      startPlace: null,
      endPlace: 'Client',
      customerId: 9,
      billable: true,
    });
    await engineSource.saveTrip('3', {
      tripDate: '2026-03-02',
      vehicleId: '2',
      miles: 4000,
      purposeType: 'personal',
      purpose: '',
      startPlace: '',
      endPlace: '',
      customerId: '9',
      billable: true,
    });
    expect(calls[1]!.method).toBe('PUT');
    expect(calls[1]!.body).toMatchObject({ miles: '40.00', customerId: null, billable: false });
  });

  it('reads and writes rates and the billable rate as exact 4-decimal values', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/mileage-rates')
        return { body: { data: [{ id: 1, effective_from: '2026-01-01', rate_per_mile: 0.7055 }] } };
      if (p === 'POST /api/ob/mileage-rates')
        return { body: { id: 2, effective_from: '2026-07-01', rate_per_mile: 0.725 } };
      if (p === 'PUT /api/ob/mileage-settings')
        return { body: { billable_rate_per_mile: 0.8125, billable_income_account_id: 41 } };
      return undefined;
    });
    expect(await engineSource.mileageRates()).toEqual([
      { id: '1', effectiveFrom: '2026-01-01', ratePerMile: 7055 },
    ]);
    expect(
      await engineSource.saveMileageRate(null, { effectiveFrom: '2026-07-01', ratePerMile: 7250 }),
    ).toEqual({
      id: '2',
      effectiveFrom: '2026-07-01',
      ratePerMile: 7250,
    });
    expect(calls[1]!.body).toEqual({ effectiveFrom: '2026-07-01', ratePerMile: '0.7250' });
    expect(
      await engineSource.saveMileageSettings({ billableRatePerMile: 8125, billableIncomeAccountId: '41' }),
    ).toEqual({ billableRatePerMile: 8125, billableIncomeAccountId: '41' });
    expect(calls[2]!.body).toEqual({ billableRatePerMile: '0.8125', billableIncomeAccountId: 41 });
  });

  it('lists every vehicle and surfaces VEHICLE_IN_USE in our words', async () => {
    const calls = stubEngine((req) => {
      const p = pathOf(req);
      if (p === 'GET /api/ob/vehicles')
        return { body: { data: [{ id: 1, name: 'Van', description: null, active: 0 }] } };
      if (p === 'DELETE /api/ob/vehicles/1')
        return {
          status: 400,
          body: { errors: [{ statusCode: 400, type: 'VEHICLE_IN_USE', message: 'The vehicle has trips' }] },
        };
      return undefined;
    });
    expect(await engineSource.vehicles()).toEqual([{ id: '1', name: 'Van', description: '', active: false }]);
    expect(calls[0]!.search).toBe('?status=all');
    await expect(engineSource.deleteVehicle('1')).rejects.toThrow(/has trips logged.*Make it inactive/);
  });

  it('maps the deduction report and keeps the missing dates of MILEAGE_RATE_MISSING', async () => {
    let missing = false;
    const calls = stubEngine((req) => {
      if (pathOf(req) !== 'GET /api/ob/reports/mileage-deduction') return undefined;
      if (missing)
        return {
          status: 400,
          body: {
            errors: [
              {
                statusCode: 400,
                type: 'MILEAGE_RATE_MISSING',
                message: 'x',
                payload: { dates: ['2024-11-05'] },
              },
            ],
          },
        };
      return {
        body: {
          from_date: '2026-01-01',
          to_date: '2026-12-31',
          rounding: 'per_trip_half_up',
          vehicles: [
            {
              vehicle_id: 2,
              vehicle_name: 'Van',
              business_miles: 155.5,
              personal_miles: 40,
              deduction: 109.74,
              rows: [
                {
                  trip_id: 1,
                  trip_date: '2026-11-03',
                  purpose_type: 'business',
                  purpose: null,
                  customer_id: null,
                  miles: 120,
                  rate_per_mile: 0.7,
                  deduction: 84,
                },
              ],
            },
          ],
          total: { business_miles: 155.5, personal_miles: 40, deduction: 109.74 },
        },
      };
    });
    const r = await engineSource.mileageDeduction({ from: '2026-01-01', to: '2026-12-31', vehicleId: '2' });
    expect(calls[0]!.search).toBe('?from_date=2026-01-01&to_date=2026-12-31&vehicle_id=2');
    expect(r.vehicles[0]).toMatchObject({
      vehicleName: 'Van',
      businessMiles: 15550,
      personalMiles: 4000,
      deduction: 10974,
    });
    expect(r.vehicles[0]!.rows[0]).toEqual({
      tripId: '1',
      tripDate: '2026-11-03',
      purposeType: 'business',
      purpose: '',
      miles: 12000,
      ratePerMile: 7000,
      deduction: 8400,
    });
    expect(r.total).toEqual({ businessMiles: 15550, personalMiles: 4000, deduction: 10974 });
    missing = true;
    const err = await engineSource.mileageDeduction({ from: '2024-01-01', to: '2024-12-31' }).catch((e) => e);
    expect(missingRateDates(err)).toEqual(['2024-11-05']);
  });
});
