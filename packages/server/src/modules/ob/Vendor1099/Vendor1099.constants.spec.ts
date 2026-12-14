import {
  BOX_CODES,
  isBoxCode,
  latestKnownYear,
  thresholdMilli,
  thresholdsForYear,
} from './Vendor1099.constants';

describe('M7-3a 1099 thresholds (data by tax year)', () => {
  it('uses 600 for NEC in 2024', () => {
    expect(thresholdMilli(2024, 'NEC-1')).toBe(600000n);
    expect(thresholdsForYear(2024).thresholds['NEC-1']).toBe(600);
  });

  it('uses 600 for NEC and general MISC boxes in 2025', () => {
    expect(thresholdMilli(2025, 'NEC-1')).toBe(600000n);
    expect(thresholdMilli(2025, 'MISC-1')).toBe(600000n);
    expect(thresholdMilli(2025, 'MISC-3')).toBe(600000n);
    expect(thresholdMilli(2025, 'MISC-6')).toBe(600000n);
  });

  it('uses 2,000 for NEC and general MISC boxes in 2026', () => {
    expect(thresholdMilli(2026, 'NEC-1')).toBe(2000000n);
    expect(thresholdMilli(2026, 'MISC-1')).toBe(2000000n);
    expect(thresholdMilli(2026, 'MISC-6')).toBe(2000000n);
  });

  it('uses the provisional 2,100 in 2027', () => {
    expect(thresholdMilli(2027, 'NEC-1')).toBe(2100000n);
    expect(thresholdMilli(2027, 'MISC-3')).toBe(2100000n);
  });

  it('keeps royalties at 10 and attorney proceeds at 600 in every year', () => {
    for (const year of [2024, 2025, 2026, 2027]) {
      expect(thresholdMilli(year, 'MISC-2')).toBe(10000n);
      expect(thresholdMilli(year, 'MISC-10')).toBe(600000n);
    }
  });

  it('falls back to the latest known year for a future year', () => {
    const latest = latestKnownYear();
    expect(latest).toBe(2027);
    expect(thresholdMilli(2031, 'NEC-1')).toBe(thresholdMilli(latest, 'NEC-1'));
    expect(thresholdsForYear(2031).source_year).toBe(latest);
  });

  it('falls back to the earliest known year for an older year', () => {
    expect(thresholdMilli(2019, 'NEC-1')).toBe(600000n);
  });

  it('lists every box with a threshold for the year', () => {
    const t = thresholdsForYear(2026);
    expect(Object.keys(t.thresholds).sort()).toEqual([...BOX_CODES].sort());
    expect(t.provisional).toBe(false);
    expect(thresholdsForYear(2027).provisional).toBe(true);
  });

  it('recognises box codes', () => {
    expect(isBoxCode('NEC-1')).toBe(true);
    expect(isBoxCode('MISC-4')).toBe(false);
    expect(isBoxCode(null)).toBe(false);
  });
});
