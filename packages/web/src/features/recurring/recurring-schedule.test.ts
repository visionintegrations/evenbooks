import { describe, expect, it } from 'vitest';
import {
  blankSchedule,
  firstOccurrence,
  intervalLabel,
  lastErrorText,
  nextOccurrence,
  toScheduleInput,
  validateSchedule,
  type ScheduleFormValues,
} from './recurring-schedule';

const base = (over: Partial<ScheduleFormValues> = {}): ScheduleFormValues => ({
  ...blankSchedule('Rent', new Date(2026, 11, 13)),
  ...over,
});

describe('recurring schedule header', () => {
  it('needs a name, and an interval and start date unless unscheduled', () => {
    expect(validateSchedule(base({ name: ' ' }))).toEqual({ name: 'Enter a template name.' });
    expect(validateSchedule(base({ repeatInterval: '0', startDate: '' }))).toMatchObject({
      repeatInterval: expect.any(String),
      startDate: expect.any(String),
    });
    expect(validateSchedule(base({ scheduleType: 'unscheduled', repeatInterval: 'x' }))).toEqual({});
  });

  it('checks the end condition', () => {
    expect(validateSchedule(base({ endKind: 'date', endDate: '2026-12-01' })).endDate).toMatch(/before/);
    expect(validateSchedule(base({ endKind: 'count', maxOccurrences: '0' })).maxOccurrences).toBeTruthy();
    expect(validateSchedule(base({ endKind: 'count', maxOccurrences: '12' }))).toEqual({});
  });

  it('sends only the fields of the chosen type and end condition', () => {
    expect(
      toScheduleInput(
        base({
          scheduleType: 'reminder',
          remindDaysBefore: '3',
          daysInAdvance: '9',
          endKind: 'count',
          maxOccurrences: '4',
        }),
      ),
    ).toEqual({
      name: 'Rent',
      scheduleType: 'reminder',
      frequency: 'month',
      repeatInterval: 1,
      startDate: '2026-12-13',
      endDate: null,
      maxOccurrences: 4,
      daysInAdvance: 0,
      remindDaysBefore: 3,
    });
  });

  it('anchors months and years to the start day, like the engine', () => {
    expect(nextOccurrence('2027-01-31', '2027-01-31', 'month', 1)).toBe('2027-02-28');
    expect(nextOccurrence('2027-02-28', '2027-01-31', 'month', 1)).toBe('2027-03-31');
    expect(nextOccurrence('2027-11-30', '2027-01-31', 'month', 3)).toBe('2028-02-29');
    expect(nextOccurrence('2024-02-29', '2024-02-29', 'year', 1)).toBe('2025-02-28');
    expect(nextOccurrence('2026-12-01', '2026-12-01', 'week', 2)).toBe('2026-12-15');
  });

  it('finds the first occurrence on or after today without back-filling', () => {
    const s = toScheduleInput(base({ startDate: '2026-11-15' }));
    expect(firstOccurrence(s, '2026-12-16')).toBe('2027-01-15');
    expect(firstOccurrence({ ...s, endDate: '2026-12-31' }, '2026-12-16')).toBeNull();
    expect(firstOccurrence({ ...s, scheduleType: 'unscheduled' }, '2026-12-16')).toBeNull();
  });

  it('labels intervals', () => {
    expect(intervalLabel({ scheduleType: 'scheduled', frequency: 'month', repeatInterval: 1 })).toBe(
      'Every month',
    );
    expect(intervalLabel({ scheduleType: 'reminder', frequency: 'week', repeatInterval: 2 })).toBe(
      'Every 2 weeks',
    );
    expect(intervalLabel({ scheduleType: 'unscheduled', frequency: 'week', repeatInterval: 2 })).toBe('');
  });

  it('shows the reason a template stopped, without the engine error code', () => {
    expect(lastErrorText('TRANSACTIONS_DATE_LOCKED: Transactions before 12/31/2026 are locked.')).toBe(
      'Transactions before 12/31/2026 are locked.',
    );
    expect(lastErrorText('CONTACT_NOT_FOUND')).toBe('CONTACT_NOT_FOUND');
    expect(lastErrorText('Connection lost')).toBe('Connection lost');
    expect(lastErrorText(null)).toBe('');
  });
});
