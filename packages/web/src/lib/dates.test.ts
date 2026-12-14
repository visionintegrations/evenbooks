import { describe, expect, it } from 'vitest';
import { applyDateKey, dueDateFor, localDateOf, toIso } from './dates';

describe('terms → due date', () => {
  it.each([
    ['due_on_receipt', '2026-12-12'],
    ['net_15', '2026-12-27'],
    ['net_30', '2027-01-11'],
    ['net_60', '2027-02-10'],
  ] as const)('%s', (terms, due) => expect(dueDateFor('2026-12-12', terms)).toBe(due));
});

describe('QBO date-field keys', () => {
  const now = new Date(2026, 11, 12);
  it.each([
    ['+', '2026-03-01'],
    ['-', '2026-02-27'],
    ['t', '2026-12-12'],
    ['m', '2026-02-01'],
    ['h', '2026-02-28'],
    ['y', '2026-01-01'],
    ['r', '2026-12-31'],
  ])('%s', (key, expected) => expect(applyDateKey('2026-02-28', key, now)).toBe(expected));

  it('ignores other keys', () => expect(applyDateKey('2026-02-28', 'x', now)).toBeNull());
});

describe('localDateOf', () => {
  const local = (iso: string) => toIso(new Date(iso));

  it('turns a UTC timestamp into the local calendar date', () => {
    expect(localDateOf('2026-12-13T02:30:00.000Z')).toBe(local('2026-12-13T02:30:00.000Z'));
  });

  it('reads a zone-less (MySQL) timestamp as UTC', () => {
    expect(localDateOf('2026-12-13 02:30:00')).toBe(local('2026-12-13T02:30:00Z'));
  });

  it('passes a plain date through', () => {
    expect(localDateOf('2026-12-13')).toBe('2026-12-13');
  });
});
