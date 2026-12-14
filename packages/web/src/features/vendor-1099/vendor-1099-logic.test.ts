import { describe, expect, it } from 'vitest';
import { defaultTaxYear, taxYearChoices } from './vendor-1099-logic';
import { draftToInput, validTaxId } from './VendorTaxFields';
import { mapSummary } from '@/data/engine/vendor1099';

const profile = {
  vendorId: '1',
  track1099: true,
  taxIdType: 'ein' as const,
  taxIdMasked: '**-***6789',
  hasTaxId: true,
  encryptionAvailable: true,
};

describe('1099 helpers', () => {
  it('defaults to last year until mid-February', () => {
    expect(defaultTaxYear('2027-02-10')).toBe(2026);
    expect(defaultTaxYear('2027-02-16')).toBe(2027);
    expect(taxYearChoices('2027-03-01')).toEqual([2027, 2026, 2025, 2024, 2023]);
  });

  it('validates 9-digit tax IDs', () => {
    expect(validTaxId('12-3456789')).toBe(true);
    expect(validTaxId('123-45-6789')).toBe(true);
    expect(validTaxId('12345678')).toBe(false);
  });

  it('builds the smallest tax profile change', () => {
    expect(draftToInput({ track1099: true, taxIdType: 'ein', taxId: undefined }, profile)).toBeNull();
    expect(draftToInput({ track1099: false, taxIdType: 'ein', taxId: undefined }, profile)).toEqual({
      track1099: false,
    });
    expect(draftToInput({ track1099: true, taxIdType: 'ein', taxId: null }, profile)).toEqual({
      track1099: true,
      taxId: null,
    });
    expect(draftToInput({ track1099: true, taxIdType: 'ssn', taxId: ' 123456789 ' }, profile)).toEqual({
      track1099: true,
      taxIdType: 'ssn',
      taxId: '123456789',
    });
  });

  it('maps the engine summary to cents and keeps box codes as keys', () => {
    const s = mapSummary({
      year: 2026,
      include: 'all',
      thresholds: { 'NEC-1': 2000 },
      thresholdsProvisional: false,
      vendors: [
        {
          vendorId: 5,
          vendorName: 'V',
          taxIdMasked: null,
          missingTaxId: true,
          boxes: { 'NEC-1': 2366.67 },
          total: 2366.67,
          aboveThreshold: true,
        },
      ],
      totals: { boxes: { 'NEC-1': 2366.67 }, total: 2366.67 },
    });
    expect(s.thresholds['NEC-1']).toBe(200000);
    expect(s.vendors[0]!.boxes['NEC-1']).toBe(236667);
    expect(s.vendors[0]!.vendorId).toBe('5');
  });
});
