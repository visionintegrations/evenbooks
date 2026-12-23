import { describe, expect, it } from 'vitest';
import { parseApiError } from '@/lib/api/errors';
import { canWith } from '@/lib/permissions';
import type { MileageRate } from '@/data/types';
import {
  BILLED_LOCKED_FIELDS,
  BILLING_LABEL,
  NOT_PRICED_HINT,
  isTripBilled,
  tripBillableCents,
  tripChargeDescription,
  mileageAbilities,
  missingRateDates,
  rateOn,
  rateTableChanges,
  settingsInput,
  showBillable,
  tripFormErrors,
  tripInput,
  tripValues,
  vehicleFormErrors,
  type TripValues,
} from './mileage-logic';

const base: TripValues = {
  tripDate: '2026-03-01',
  vehicleId: 'v1',
  purposeType: 'business',
  miles: '120.5',
  purpose: 'Site visit',
  customerId: 'c1',
  billable: true,
  startPlace: ' Office ',
  endPlace: '',
};

describe('trip form', () => {
  it('checks date, vehicle and miles (exact, at most 2 decimals)', () => {
    expect(tripFormErrors(base)).toEqual({});
    expect(tripFormErrors({ ...base, tripDate: '', vehicleId: '', miles: '' })).toEqual({
      tripDate: 'Enter the trip date.',
      vehicleId: 'Choose a vehicle.',
      miles: 'Enter the miles driven.',
    });
    expect(tripFormErrors({ ...base, miles: '12.345' }).miles).toMatch(/up to 2 decimal/);
    expect(tripFormErrors({ ...base, miles: '0' }).miles).toMatch(/above 0/);
    expect(tripFormErrors({ ...base, miles: '-3' }).miles).toMatch(/above 0/);
  });

  it('shows Billable only for a business trip with a customer', () => {
    expect(showBillable(base)).toBe(true);
    expect(showBillable({ ...base, customerId: '' })).toBe(false);
    expect(showBillable({ ...base, purposeType: 'personal' })).toBe(false);
  });

  it('builds the input with exact miles and drops customer/billable when they do not apply', () => {
    expect(tripInput(base)).toEqual({
      tripDate: '2026-03-01',
      vehicleId: 'v1',
      miles: 12050,
      purposeType: 'business',
      purpose: 'Site visit',
      startPlace: ' Office ',
      endPlace: '',
      customerId: 'c1',
      billable: true,
    });
    expect(tripInput({ ...base, purposeType: 'personal' })).toMatchObject({
      customerId: null,
      billable: false,
    });
    expect(tripInput({ ...base, customerId: '' })).toMatchObject({ customerId: null, billable: false });
  });

  it('starts a new trip today as business, and loads a trip for edit', () => {
    expect(tripValues(null, '2026-12-14', 'v2')).toMatchObject({
      tripDate: '2026-12-14',
      vehicleId: 'v2',
      purposeType: 'business',
      miles: '',
    });
    const v = tripValues(
      {
        id: 't1',
        tripDate: '2026-01-02',
        vehicleId: 'v1',
        vehicleName: 'Van',
        miles: 4000,
        purposeType: 'personal',
        purpose: '',
        startPlace: '',
        endPlace: '',
        customerId: null,
        customerName: '',
        billable: false,
        deduction: null,
        billingStatus: 'not_billable',
        billableAmount: null,
        invoiceId: null,
      },
      '2026-12-14',
    );
    expect(v).toMatchObject({ tripDate: '2026-01-02', miles: '40', purposeType: 'personal', customerId: '' });
  });

  it('needs a vehicle name', () => {
    expect(vehicleFormErrors({ name: ' ', description: '', active: true })).toEqual({
      name: 'Enter a name for the vehicle.',
    });
    expect(vehicleFormErrors({ name: 'Van', description: '', active: true })).toEqual({});
  });
});

describe('rate table', () => {
  const rates: MileageRate[] = [
    { id: 'r2', effectiveFrom: '2026-07-01', ratePerMile: 7250 },
    { id: 'r1', effectiveFrom: '2025-01-01', ratePerMile: 7000 },
  ];

  it('finds the rate in force on a date', () => {
    expect(rateOn(rates, '2026-06-30')?.id).toBe('r1');
    expect(rateOn(rates, '2026-07-01')?.id).toBe('r2');
    expect(rateOn(rates, '2024-12-31')).toBeNull();
  });

  it('sends only changed, new and removed rates, exact to 4 decimals', () => {
    const { errors, changes } = rateTableChanges(rates, [
      { id: 'r2', effectiveFrom: '2026-07-01', ratePerMile: '0.7055' },
      { effectiveFrom: '2027-01-01', ratePerMile: '0.73' },
      { effectiveFrom: '', ratePerMile: '' },
    ]);
    expect(errors).toEqual({});
    expect(changes).toEqual({
      creates: [{ effectiveFrom: '2027-01-01', ratePerMile: 7300 }],
      updates: [{ id: 'r2', effectiveFrom: '2026-07-01', ratePerMile: 7055 }],
      deletes: ['r1'],
    });
  });

  it('leaves unchanged rows alone', () => {
    const { changes } = rateTableChanges(rates, [
      { id: 'r2', effectiveFrom: '2026-07-01', ratePerMile: '0.725' },
      { id: 'r1', effectiveFrom: '2025-01-01', ratePerMile: '0.70' },
    ]);
    expect(changes).toEqual({ creates: [], updates: [], deletes: [] });
  });

  it('refuses duplicate dates, a fifth decimal and missing values', () => {
    const { errors } = rateTableChanges(rates, [
      { id: 'r2', effectiveFrom: '2026-07-01', ratePerMile: '0.72555' },
      { id: 'r1', effectiveFrom: '2026-07-01', ratePerMile: '0.70' },
      { effectiveFrom: '2027-01-01', ratePerMile: '' },
      { effectiveFrom: '', ratePerMile: '0.5' },
    ]);
    expect(errors).toEqual({
      'rate-0': 'Enter a rate above 0, with up to 4 decimal places.',
      'date-1': 'Another rate starts on this date.',
      'rate-2': 'Enter the rate per mile.',
      'date-3': 'Enter the date the rate starts.',
    });
  });
});

describe('settings and errors', () => {
  it('reads the billable rate exactly; blank clears it', () => {
    expect(settingsInput({ billableRatePerMile: '0.8125', billableIncomeAccountId: '7' })).toEqual({
      input: { billableRatePerMile: 8125, billableIncomeAccountId: '7' },
    });
    expect(settingsInput({ billableRatePerMile: ' ', billableIncomeAccountId: '' })).toEqual({
      input: { billableRatePerMile: null, billableIncomeAccountId: null },
    });
    expect(settingsInput({ billableRatePerMile: '0.81255', billableIncomeAccountId: '' }).errors).toEqual({
      billableRatePerMile: 'Enter a rate above 0, with up to 4 decimal places.',
    });
  });

  it('maps engine codes to our messages and fields', () => {
    const inUse = parseApiError(400, { errors: [{ type: 'VEHICLE_IN_USE', message: 'engine text' }] });
    expect(inUse.message).toMatch(/has trips logged.*Make it inactive/);
    const miles = parseApiError(400, { errors: [{ type: 'TRIP_MILES_INVALID' }] });
    expect(miles.fieldErrors).toEqual({ miles: 'Enter miles above 0, with up to 2 decimal places.' });
    const dup = parseApiError(400, { errors: [{ type: 'MILEAGE_RATE_DUPLICATE_DATE' }] });
    expect(dup.fieldErrors.effectiveFrom).toBe('A rate already starts on this date.');
    expect(
      parseApiError(400, { errors: [{ type: 'TRIP_PERSONAL_NOT_BILLABLE' }] }).fieldErrors.billable,
    ).toMatch(/personal trip/);
  });

  it('reads the missing dates from MILEAGE_RATE_MISSING only', () => {
    const err = parseApiError(400, {
      errors: [{ type: 'MILEAGE_RATE_MISSING', payload: { dates: ['2024-11-05', '2024-12-01'] } }],
    });
    expect(missingRateDates(err)).toEqual(['2024-11-05', '2024-12-01']);
    expect(err.message).toMatch(/before your first mileage rate/);
    expect(missingRateDates(parseApiError(400, { errors: [{ type: 'VEHICLE_IN_USE' }] }))).toBeNull();
    expect(missingRateDates(new Error('x'))).toBeNull();
  });

  it('maps the role to mileage abilities', () => {
    const can = canWith([
      { subject: 'Mileage', action: 'View' },
      { subject: 'Preferences', action: 'manage-accounting-settings' },
    ]);
    expect(mileageAbilities(can)).toEqual({ view: true, manage: false, editSettings: true });
    expect(mileageAbilities(canWith(undefined))).toEqual({ view: false, manage: false, editSettings: false });
  });
});

describe('billable trips (M7-3d-c)', () => {
  it('prices a trip like the engine: 120 mi × 0.80 = 96.00, half up per trip', () => {
    expect(tripBillableCents(12000, 8000)).toBe(9600);
    expect(tripBillableCents(1001, 8000)).toBe(801); // 8.008 -> 8.01
  });
  it('writes the same invoice line text as the engine', () => {
    expect(tripChargeDescription({ tripDate: '2025-02-03', miles: 12000, purpose: 'Site visit' }, 8000)).toBe(
      'Mileage 2025-02-03: 120 mi at 0.80/mi, Site visit',
    );
    expect(tripChargeDescription({ tripDate: '2025-02-03', miles: 1050, purpose: ' ' }, 7250)).toBe(
      'Mileage 2025-02-03: 10.5 mi at 0.725/mi',
    );
  });
  it('labels the billing states and knows a billed trip', () => {
    expect(BILLING_LABEL.billed).toBe('Billed');
    expect(BILLING_LABEL.not_billable).toBe('');
    expect(BILLING_LABEL.not_priced).toBe('Not ready to bill');
    expect(NOT_PRICED_HINT).toMatch(/save this trip/i);
    expect(isTripBilled({ billingStatus: 'billed' })).toBe(true);
    expect(isTripBilled({ billingStatus: 'unbilled' })).toBe(false);
    expect(BILLED_LOCKED_FIELDS).not.toContain('purpose');
    expect(BILLED_LOCKED_FIELDS).toContain('miles');
  });
});
