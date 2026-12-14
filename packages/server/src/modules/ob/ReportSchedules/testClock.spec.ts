import { assertTestClockAllowed, testClockEnabled } from './testClock';

describe('M7.4e test clock gate', () => {
  it('is off unless the flag is set', () => {
    expect(testClockEnabled({})).toBe(false);
    expect(testClockEnabled({ OB_REPORT_SCHEDULE_TEST_CLOCK: 'true' })).toBe(
      true,
    );
  });

  it('is refused in production without the explicit opt-in', () => {
    const prod = {
      OB_REPORT_SCHEDULE_TEST_CLOCK: 'true',
      NODE_ENV: 'production',
    };
    expect(testClockEnabled(prod)).toBe(false);
    expect(() => assertTestClockAllowed(prod)).toThrow(/refused/);
    const optIn = { ...prod, OB_REPORT_SCHEDULE_TEST_CLOCK_ALLOW_PROD: 'true' };
    expect(testClockEnabled(optIn)).toBe(true);
    expect(() => assertTestClockAllowed(optIn)).not.toThrow();
    expect(() =>
      assertTestClockAllowed({ NODE_ENV: 'production' }),
    ).not.toThrow();
  });
});
