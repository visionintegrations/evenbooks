import { describe, expect, it } from 'vitest';
import type { EstimateProgressLine } from '@/data/sales-docs';
import {
  overRemaining,
  progressAmounts,
  progressBody,
  progressError,
  progressTotal,
} from './progress-invoice';

const line = (index: number, amount: number, invoiced = 0): EstimateProgressLine => ({
  index,
  itemId: '1',
  description: `Line ${index}`,
  amount,
  invoicedToDate: invoiced,
  remaining: amount - invoiced,
});

describe('progressAmounts', () => {
  const lines = [line(1, 100_000, 40_000), line(2, 50_000, 20_000)];

  it('remaining takes each line remainder', () => {
    expect(progressAmounts(lines, 'remaining')).toEqual({ 1: 60_000, 2: 30_000 });
  });

  it('percentage rounds each line half away from zero and caps at the remainder', () => {
    expect(progressAmounts([line(1, 33_333)], 'percentage', { percentage: 50 })).toEqual({ 1: 16_667 });
    // 70% of 1,000.00 = 700.00 but only 600.00 is left.
    expect(progressAmounts(lines, 'percentage', { percentage: 70 })[1]).toBe(60_000);
  });

  it('a line within one cent of its remainder takes the exact remainder', () => {
    // 3 x 33.33% of 100.00 leaves 0.01 that the last invoice must take.
    const l = line(1, 10_000, 6_666);
    expect(progressAmounts([l], 'percentage', { percentage: 33.33 })).toEqual({ 1: 3_334 });
    expect(progressAmounts([l], 'lines', { custom: { 1: 3_333 } })).toEqual({ 1: 3_334 });
  });

  it('custom amounts are capped at the remainder and blanks are zero', () => {
    expect(progressAmounts(lines, 'lines', { custom: { 1: 99_999, 2: null } })).toEqual({ 1: 60_000, 2: 0 });
    expect(overRemaining(lines, { 1: 99_999, 2: 100 })).toEqual([1]);
  });
});

describe('progressError and progressBody', () => {
  it('requires a percentage in (0, 100] and something to invoice', () => {
    expect(progressError('percentage', { 1: 0 }, 0)).toMatch(/percentage/);
    expect(progressError('percentage', { 1: 5 }, 101)).toMatch(/percentage/);
    expect(progressError('lines', { 1: 0, 2: 0 })).toMatch(/nothing/);
    expect(progressError('lines', { 1: 1 })).toBeNull();
  });

  it('builds the body for each mode, sending only lines with an amount', () => {
    expect(progressBody('remaining', { 1: 5 })).toEqual({ mode: 'remaining' });
    expect(progressBody('percentage', { 1: 5 }, 40)).toEqual({ mode: 'percentage', percentage: 40 });
    expect(progressBody('lines', { 1: 60_000, 2: 0 })).toEqual({
      mode: 'lines',
      lines: [{ estimateEntryIndex: 1, amount: 60_000 }],
    });
    expect(progressTotal({ 1: 60_000, 2: 1 })).toBe(60_001);
  });
});
