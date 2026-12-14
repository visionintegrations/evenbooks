import {
  MileageError,
  assertTripBillingRules,
  datesWithoutRate,
  formatScaled,
  parseMiles,
  parseRate,
  parseScaled,
  rateInForce,
  tripDeductionCents,
} from './mileage.utils';

const errType = (fn: () => unknown) => {
  try {
    fn();
  } catch (e: any) {
    return e.errorType;
  }
  return null;
};

describe('mileage decimals', () => {
  it('parses decimals exactly and refuses extra digits', () => {
    expect(parseScaled('120', 2)).toBe(12000n);
    expect(parseScaled(120.5, 2)).toBe(12050n);
    expect(parseScaled('0.700', 4)).toBe(7000n);
    expect(parseScaled('1.23450', 4)).toBe(12345n);
    expect(parseScaled('1.23456', 4)).toBeNull();
    expect(parseScaled('-1', 2)).toBeNull();
    expect(parseScaled('abc', 2)).toBeNull();
    expect(parseScaled(1e21, 2)).toBeNull();
    expect(formatScaled(8400n, 2)).toBe('84.00');
    expect(formatScaled(7000n, 4)).toBe('0.7000');
  });

  it('validates miles and rates', () => {
    expect(parseMiles('12.25')).toBe(1225n);
    expect(errType(() => parseMiles(0))).toBe(MileageError.TRIP_MILES_INVALID);
    expect(errType(() => parseMiles(-3))).toBe(MileageError.TRIP_MILES_INVALID);
    expect(errType(() => parseMiles('1.234'))).toBe(
      MileageError.TRIP_MILES_INVALID,
    );
    expect(errType(() => parseMiles(null))).toBe(
      MileageError.TRIP_MILES_INVALID,
    );
    expect(errType(() => parseMiles('100000000'))).toBe(
      MileageError.TRIP_MILES_INVALID,
    );
    expect(parseRate('0.655')).toBe(6550n);
    expect(errType(() => parseRate(0))).toBe(MileageError.MILEAGE_RATE_INVALID);
    // DECIMAL(13,4): 9 whole digits at most.
    expect(parseRate('999999999.9999')).toBe(9_999_999_999_999n);
    expect(errType(() => parseRate('1000000000'))).toBe(
      MileageError.MILEAGE_RATE_INVALID,
    );
  });

  it('rounds each trip half up to cents (worked example 120 × 0.700 = 84.00)', () => {
    expect(formatScaled(tripDeductionCents(12000n, 7000n), 2)).toBe('84.00');
    // 10.01 × 0.655 = 6.55655 → 6.56
    expect(tripDeductionCents(1001n, 6550n)).toBe(656n);
    // 1 × 0.005 = 0.005 → 0.01 (half up)
    expect(tripDeductionCents(100n, 50n)).toBe(1n);
    // 1 × 0.0049 → 0.00
    expect(tripDeductionCents(100n, 49n)).toBe(0n);
  });
});

describe('mileage rates in force', () => {
  const rates = [
    { effectiveFrom: '2025-07-01', ratePerMile: '0.7500' },
    { effectiveFrom: '2025-01-01', ratePerMile: '0.7000' },
  ];

  it('takes the latest rate on or before the trip date', () => {
    expect(rateInForce(rates, '2025-06-30')?.ratePerMile).toBe('0.7000');
    expect(rateInForce(rates, '2025-07-01')?.ratePerMile).toBe('0.7500');
    expect(rateInForce(rates, '2024-12-31')).toBeNull();
    expect(
      rateInForce(rates, new Date(2025, 6, 2))?.ratePerMile, // local 2025-07-02
    ).toBe('0.7500');
  });

  it('lists business trip dates without a rate, sorted and distinct', () => {
    expect(
      datesWithoutRate(rates, [
        { tripDate: '2024-12-30', purposeType: 'business' },
        { tripDate: '2024-11-02', purposeType: 'business' },
        { tripDate: '2024-12-30', purposeType: 'business' },
        { tripDate: '2024-10-01', purposeType: 'personal' },
        { tripDate: '2025-02-01', purposeType: 'business' },
      ]),
    ).toEqual(['2024-11-02', '2024-12-30']);
  });
});

describe('trip billing rules', () => {
  it('refuses billable personal trips and billable trips without a customer', () => {
    expect(
      errType(() =>
        assertTripBillingRules({
          purposeType: 'personal',
          billable: true,
          customerId: 1,
        }),
      ),
    ).toBe(MileageError.TRIP_PERSONAL_NOT_BILLABLE);
    expect(
      errType(() =>
        assertTripBillingRules({ purposeType: 'business', billable: true }),
      ),
    ).toBe(MileageError.TRIP_BILLABLE_NEEDS_CUSTOMER);
    expect(
      errType(() =>
        assertTripBillingRules({
          purposeType: 'business',
          billable: true,
          customerId: 3,
        }),
      ),
    ).toBeNull();
  });
});
