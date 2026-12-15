import {
  assertMileageIncomeAccount,
  desiredTripCharge,
  tripBilledChanges,
  tripBillingStatus,
  tripChargeCostCents,
  tripChargeDescription,
} from './tripBilling.utils';

const trip = (over: Record<string, unknown> = {}) => ({
  id: 7,
  tripDate: '2025-02-03',
  vehicleId: 1,
  miles: '120.00',
  purposeType: 'business' as const,
  purpose: 'Site visit',
  customerId: 5,
  billable: true,
  ...over,
});

describe('M7-3d-c trip charge cost', () => {
  it('is miles x billable rate, exact, rounded half up to cents', () => {
    expect(tripChargeCostCents(12000n, 8000n)).toBe(9600n); // 120 x 0.8000 = 96.00
    expect(tripChargeCostCents(1001n, 7000n)).toBe(701n); // 10.01 x 0.70 = 7.007
    expect(tripChargeCostCents(50n, 7250n)).toBe(36n); // 0.5 x 0.725 = 0.3625
    expect(tripChargeCostCents(1n, 5000n)).toBe(1n); // 0.01 x 0.5 = 0.005 -> 0.01
  });
});

describe('M7-3d-c desired trip charge', () => {
  it('builds the worked example charge (96.00, base currency, line 1)', () => {
    expect(desiredTripCharge(trip(), 8000n, 'USD')).toEqual({
      sourceType: 'trip',
      sourceId: 7,
      sourceLineIndex: 1,
      customerId: 5,
      projectId: null,
      description: 'Mileage 2025-02-03: 120 mi at 0.80/mi, Site visit',
      costAmount: 96,
      currencyCode: 'USD',
    });
  });

  it('has no charge for personal, unflagged, customer-less trips or without a rate', () => {
    expect(desiredTripCharge(trip({ billable: false }), 8000n, 'USD')).toBe(
      null,
    );
    expect(
      desiredTripCharge(trip({ purposeType: 'personal' }), 8000n, 'USD'),
    ).toBe(null);
    expect(desiredTripCharge(trip({ customerId: null }), 8000n, 'USD')).toBe(
      null,
    );
    expect(desiredTripCharge(trip(), null, 'USD')).toBe(null);
  });

  it('uses the billable flag stored as 0/1', () => {
    expect(desiredTripCharge(trip({ billable: 1 }), 8000n, 'USD')).not.toBe(
      null,
    );
    expect(desiredTripCharge(trip({ billable: 0 }), 8000n, 'USD')).toBe(null);
  });
});

describe('M7-3d-c charge description', () => {
  it('names date, miles and rate, then the purpose when there is one', () => {
    expect(tripChargeDescription(trip({ miles: '10.50' }), 7250n)).toBe(
      'Mileage 2025-02-03: 10.5 mi at 0.725/mi, Site visit',
    );
    expect(tripChargeDescription(trip({ purpose: null }), 8000n)).toBe(
      'Mileage 2025-02-03: 120 mi at 0.80/mi',
    );
  });
});

describe('M7-3d-c billed trip lock', () => {
  it('lists the locked fields that change', () => {
    const cur = trip();
    expect(tripBilledChanges(cur, { ...cur, purpose: 'Other' })).toEqual([]);
    expect(
      tripBilledChanges(cur, { ...cur, startPlace: 'A', endPlace: 'B' }),
    ).toEqual([]);
    expect(tripBilledChanges(cur, { ...cur, miles: '120' })).toEqual([]);
    expect(tripBilledChanges(cur, { ...cur, miles: '121.00' })).toEqual([
      'miles',
    ]);
    expect(
      tripBilledChanges(cur, { ...cur, customerId: 6, billable: false }),
    ).toEqual(['customerId', 'billable']);
    expect(
      tripBilledChanges(cur, {
        ...cur,
        tripDate: '2025-02-04',
        vehicleId: 2,
        purposeType: 'personal',
      }),
    ).toEqual(['tripDate', 'vehicleId', 'purposeType']);
  });

  it('compares dates stored as Date objects by day', () => {
    const cur = trip({ tripDate: new Date(2025, 1, 3) });
    expect(tripBilledChanges(cur, { ...cur, tripDate: '2025-02-03' })).toEqual(
      [],
    );
  });
});

describe('M7-3d-c billing status', () => {
  it('reads the status from the charge and the rate', () => {
    expect(tripBillingStatus(trip({ billable: false }), null, true)).toBe(
      'not_billable',
    );
    expect(tripBillingStatus(trip(), null, false)).toBe('no_rate');
    // A billable trip saved before 3d-c has no charge yet: nothing to add in the drawer.
    expect(tripBillingStatus(trip(), null, true)).toBe('not_priced');
    expect(tripBillingStatus(trip(), { status: 'unbilled' }, true)).toBe(
      'unbilled',
    );
    expect(tripBillingStatus(trip(), { status: 'billed' }, false)).toBe(
      'billed',
    );
    // A billed trip stays billed even if it was later un-flagged (it cannot be).
    expect(
      tripBillingStatus(trip({ billable: false }), { status: 'billed' }, true),
    ).toBe('billed');
  });
});

describe('M7-3d-c mileage income account setting', () => {
  const errType = (fn: () => unknown) => {
    try {
      fn();
    } catch (e: any) {
      return e.errorType;
    }
    return null;
  };
  it('accepts an income or other-income account', () => {
    expect(
      errType(() => assertMileageIncomeAccount({ accountType: 'income' })),
    ).toBe(null);
    expect(
      errType(() =>
        assertMileageIncomeAccount({ accountType: 'other-income' }),
      ),
    ).toBe(null);
  });
  it('refuses a missing account or another type (MILEAGE_ACCOUNT_INVALID)', () => {
    expect(errType(() => assertMileageIncomeAccount(null))).toBe(
      'MILEAGE_ACCOUNT_INVALID',
    );
    expect(
      errType(() => assertMileageIncomeAccount({ accountType: 'expense' })),
    ).toBe('MILEAGE_ACCOUNT_INVALID');
    expect(
      errType(() => assertMileageIncomeAccount({ accountType: 'bank' })),
    ).toBe('MILEAGE_ACCOUNT_INVALID');
  });
});
