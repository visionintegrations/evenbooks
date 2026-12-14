import {
  advance,
  initialState,
  intervalLabel,
  Schedule,
  toDateString,
  triggerDate,
  validateSchedule,
} from './schedule';

const monthly = (over: Partial<Schedule> = {}): Schedule => ({
  scheduleType: 'scheduled',
  frequency: 'month',
  repeatInterval: 1,
  startDate: '2026-01-31',
  daysInAdvance: 0,
  ...over,
});

describe('B4 schedule', () => {
  describe('toDateString', () => {
    it('formats a Date in UTC, so a DATE value never shifts a day on a non-UTC host', () => {
      // Midnight and late evening UTC: one of the two crosses the local date line on any non-UTC host.
      expect(toDateString(new Date('2026-12-01T00:00:00Z'))).toBe('2026-12-01');
      expect(toDateString(new Date('2026-12-01T23:59:00Z'))).toBe('2026-12-01');
      expect(toDateString('2026-12-01')).toBe('2026-12-01');
      expect(toDateString('2026-02-30')).toBeNull();
    });
  });

  describe('validateSchedule', () => {
    it('accepts an unscheduled template with no dates', () => {
      expect(() =>
        validateSchedule({ scheduleType: 'unscheduled' }),
      ).not.toThrow();
    });

    it('requires an interval and start date for scheduled and reminder', () => {
      expect(() =>
        validateSchedule({ scheduleType: 'scheduled', frequency: 'month' }),
      ).toThrow(
        expect.objectContaining({ errorType: 'RECURRING_SCHEDULE_REQUIRED' }),
      );
      expect(() =>
        validateSchedule(
          monthly({ scheduleType: 'reminder', repeatInterval: 0 }),
        ),
      ).toThrow(
        expect.objectContaining({ errorType: 'RECURRING_SCHEDULE_REQUIRED' }),
      );
    });

    it('rejects an end date before the start date', () => {
      expect(() =>
        validateSchedule(monthly({ endDate: '2026-01-01' })),
      ).toThrow(
        expect.objectContaining({ errorType: 'RECURRING_END_DATE_INVALID' }),
      );
    });

    it('rejects an unknown schedule type', () => {
      expect(() => validateSchedule({ scheduleType: 'weekly' as any })).toThrow(
        expect.objectContaining({
          errorType: 'RECURRING_SCHEDULE_TYPE_INVALID',
        }),
      );
    });
  });

  describe('initialState', () => {
    it('starts at the start date when it is today or later', () => {
      expect(
        initialState(monthly({ startDate: '2026-12-20' }), '2026-12-13'),
      ).toEqual({
        nextDate: '2026-12-20',
        triggerDate: '2026-12-20',
        status: 'active',
      });
    });

    it('does not back-fill a past start: first anchored occurrence on or after today', () => {
      // Anchored to the 31st: Dec 31 is the first on/after Dec 13.
      expect(initialState(monthly(), '2026-12-13').nextDate).toBe('2026-12-31');
      expect(
        initialState(monthly({ startDate: '2026-11-15' }), '2026-12-16')
          .nextDate,
      ).toBe('2027-01-15');
    });

    it('is completed when the end date is already passed', () => {
      expect(
        initialState(
          monthly({ startDate: '2026-01-01', endDate: '2026-06-30' }),
          '2026-12-13',
        ),
      ).toEqual({ nextDate: null, triggerDate: null, status: 'completed' });
    });

    it('is completed when max occurrences are used', () => {
      expect(
        initialState(monthly({ maxOccurrences: 3 }), '2026-12-13', 3).status,
      ).toBe('completed');
    });

    it('has no dates for an unscheduled template', () => {
      expect(
        initialState({ scheduleType: 'unscheduled' }, '2026-12-13'),
      ).toEqual({
        nextDate: null,
        triggerDate: null,
        status: 'active',
      });
    });
  });

  describe('triggerDate', () => {
    it('creates scheduled templates N days in advance', () => {
      expect(triggerDate(monthly({ daysInAdvance: 5 }), '2027-01-03')).toBe(
        '2026-12-29',
      );
    });

    it('reminds N days before the transaction date', () => {
      expect(
        triggerDate(
          monthly({ scheduleType: 'reminder', remindDaysBefore: 2 }),
          '2027-01-01',
        ),
      ).toBe('2026-12-30');
    });

    it('never triggers unscheduled templates', () => {
      expect(
        triggerDate({ scheduleType: 'unscheduled' }, '2027-01-01'),
      ).toBeNull();
    });
  });

  describe('advance', () => {
    it('keeps month-end anchoring (31st → Feb 28 → Mar 31)', () => {
      const s = monthly();
      expect(advance(s, '2027-01-31', 1).nextDate).toBe('2027-02-28');
      expect(advance(s, '2027-02-28', 2).nextDate).toBe('2027-03-31');
    });

    it('steps every N weeks and days', () => {
      expect(
        advance(
          monthly({
            frequency: 'week',
            repeatInterval: 2,
            startDate: '2026-12-01',
          }),
          '2026-12-01',
          1,
        ).nextDate,
      ).toBe('2026-12-15');
      expect(
        advance(
          monthly({
            frequency: 'day',
            repeatInterval: 3,
            startDate: '2026-12-01',
          }),
          '2026-12-01',
          1,
        ).nextDate,
      ).toBe('2026-12-04');
    });

    it('steps yearly on the anchor month and day', () => {
      expect(
        advance(
          monthly({ frequency: 'year', startDate: '2024-02-29' }),
          '2024-02-29',
          1,
        ).nextDate,
      ).toBe('2025-02-28');
    });

    it('completes after the last occurrence by count', () => {
      expect(advance(monthly({ maxOccurrences: 2 }), '2027-01-31', 2)).toEqual({
        nextDate: null,
        triggerDate: null,
        status: 'completed',
      });
    });

    it('completes when the next date passes the end date', () => {
      expect(
        advance(monthly({ endDate: '2027-02-15' }), '2027-01-31', 1).status,
      ).toBe('completed');
    });

    it('recomputes the trigger date with days in advance', () => {
      expect(advance(monthly({ daysInAdvance: 3 }), '2027-01-31', 1)).toEqual({
        nextDate: '2027-02-28',
        triggerDate: '2027-02-25',
        status: 'active',
      });
    });
  });

  it('labels the interval as the list shows it', () => {
    expect(intervalLabel(monthly())).toBe('Every month');
    expect(
      intervalLabel(monthly({ frequency: 'week', repeatInterval: 2 })),
    ).toBe('Every 2 weeks');
    expect(intervalLabel({ scheduleType: 'unscheduled' })).toBe('');
  });
});
