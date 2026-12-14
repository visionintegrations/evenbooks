/**
 * Evenbooks M7.4e: `POST /ob/report-schedules/run-due {as_of}` runs the scheduler for a chosen date. It is for
 * dev and test only: on with OB_REPORT_SCHEDULE_TEST_CLOCK=true, and refused in production unless
 * OB_REPORT_SCHEDULE_TEST_CLOCK_ALLOW_PROD=true (the CI and demo stacks run NODE_ENV=production), as the M7a
 * test payment provider does.
 */
type Env = Record<string, string | undefined>;

const isTrue = (v: string | undefined) => String(v).toLowerCase() === 'true';

export function testClockEnabled(env: Env): boolean {
  if (!isTrue(env.OB_REPORT_SCHEDULE_TEST_CLOCK)) return false;
  if (env.NODE_ENV === 'production') {
    return isTrue(env.OB_REPORT_SCHEDULE_TEST_CLOCK_ALLOW_PROD);
  }
  return true;
}

/** Boot check: refuse to start with the test clock on in production without the explicit opt-in. */
export function assertTestClockAllowed(env: Env): void {
  if (
    isTrue(env.OB_REPORT_SCHEDULE_TEST_CLOCK) &&
    env.NODE_ENV === 'production' &&
    !isTrue(env.OB_REPORT_SCHEDULE_TEST_CLOCK_ALLOW_PROD)
  ) {
    throw new Error(
      'OB_REPORT_SCHEDULE_TEST_CLOCK=true is refused when NODE_ENV=production ' +
        '(set OB_REPORT_SCHEDULE_TEST_CLOCK_ALLOW_PROD=true only for a test or demo install).',
    );
  }
}
