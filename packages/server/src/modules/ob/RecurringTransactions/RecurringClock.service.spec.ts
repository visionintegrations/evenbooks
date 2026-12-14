import { RecurringClock } from './RecurringClock.service';

describe('B4 RecurringClock', () => {
  afterEach(() => jest.useRealTimers());

  const clock = (timezone?: string) =>
    new RecurringClock({
      getTenantMetadata: async () => (timezone ? { timezone } : undefined),
    } as any);

  it("uses the organization's timezone, not the host's, for today", async () => {
    // 21:30 Pacific on Dec 13 is already Dec 14 in New York.
    jest.useFakeTimers({ now: new Date('2026-12-14T05:30:00Z') });
    await expect(clock('America/New_York').today()).resolves.toBe('2026-12-14');
    await expect(clock('America/Los_Angeles').today()).resolves.toBe(
      '2026-12-13',
    );
  });
});
