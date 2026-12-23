import { describe, expect, it } from 'vitest';
import { inferFilterKind, isFilterActive, matchesFilter, parseBound } from './column-filters';

describe('inferFilterKind', () => {
  it('uses a declared kind first', () => {
    expect(inferFilterKind([1, 2], 'number', 'right')).toBe('number');
    expect(inferFilterKind(['a'], false)).toBeNull();
  });
  it('reads right-aligned numbers as money and others as plain numbers', () => {
    expect(inferFilterKind([100, null, 250], undefined, 'right')).toBe('money');
    expect(inferFilterKind([1, 2])).toBe('number');
  });
  it('recognises calendar dates', () => {
    expect(inferFilterKind(['2026-01-05', '', '2026-02-01T23:00:00Z'])).toBe('date');
  });
  it('offers a choice list only for a few repeating values', () => {
    expect(inferFilterKind(['Open', 'Paid', 'Open', 'Paid'])).toBe('choice');
    expect(inferFilterKind(['Ann', 'Bea', 'Cal'])).toBe('text');
  });
  it('has no filter for a column with nothing in it', () => {
    expect(inferFilterKind(['', null, undefined])).toBeNull();
  });
});

describe('matchesFilter', () => {
  it('matches text anywhere, ignoring case', () => {
    expect(matchesFilter({ kind: 'text', value: 'SUP' }, 'Acme Supplies')).toBe(true);
    expect(matchesFilter({ kind: 'text', value: 'x' }, null)).toBe(false);
  });
  it('matches a choice exactly', () => {
    expect(matchesFilter({ kind: 'choice', value: 'Paid' }, 'Paid')).toBe(true);
    expect(matchesFilter({ kind: 'choice', value: 'Paid' }, 'Partly Paid')).toBe(false);
  });
  it('compares money typed in dollars against cents, both ends included', () => {
    const f = { kind: 'money', from: '1,000', to: '1000.50' } as const;
    expect(matchesFilter(f, 100_000)).toBe(true);
    expect(matchesFilter(f, 100_050)).toBe(true);
    expect(matchesFilter(f, 100_051)).toBe(false);
    expect(matchesFilter(f, 99_999)).toBe(false);
    expect(matchesFilter(f, null)).toBe(false);
  });
  it('handles negative amounts', () => {
    expect(matchesFilter({ kind: 'money', from: '', to: '-5' }, -600)).toBe(true);
    expect(matchesFilter({ kind: 'money', from: '', to: '-5' }, -400)).toBe(false);
  });
  it('ignores a bound that is not a number yet', () => {
    expect(matchesFilter({ kind: 'number', from: '-', to: '' }, 3)).toBe(true);
    expect(matchesFilter({ kind: 'number', from: '4', to: '' }, 3)).toBe(false);
  });
  it('compares the calendar date as written, whatever the time zone', () => {
    const f = { kind: 'date', from: '2026-03-01', to: '2026-03-01' } as const;
    expect(matchesFilter(f, '2026-03-01')).toBe(true);
    expect(matchesFilter(f, '2026-03-01T23:30:00Z')).toBe(true);
    expect(matchesFilter(f, '2026-02-28')).toBe(false);
    expect(matchesFilter(f, '')).toBe(false);
  });
  it('knows when a filter does nothing', () => {
    expect(isFilterActive({ kind: 'text', value: '  ' })).toBe(false);
    expect(isFilterActive({ kind: 'date', from: '', to: '' })).toBe(false);
    expect(isFilterActive({ kind: 'money', from: '', to: '1' })).toBe(true);
  });
});

describe('duration bounds', () => {
  it('takes h:mm or decimal hours, as minutes', () => {
    expect(parseBound('duration', '1:30')).toBe(90);
    expect(parseBound('duration', '1.5')).toBe(90);
    expect(parseBound('duration', '1,5')).toBe(90);
    expect(parseBound('duration', '1,500')).toBeNull();
    expect(parseBound('duration', ':45')).toBe(45);
    expect(parseBound('duration', '0.1')).toBe(6);
    expect(parseBound('duration', '1:75')).toBeNull();
    expect(parseBound('duration', '1:')).toBeNull();
    expect(matchesFilter({ kind: 'duration', from: '1:30', to: '1.5' }, 90)).toBe(true);
    expect(matchesFilter({ kind: 'duration', from: '1:31', to: '' }, 90)).toBe(false);
  });
});
