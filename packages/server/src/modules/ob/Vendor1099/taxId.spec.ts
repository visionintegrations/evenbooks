import { maskTaxId, normaliseTaxId } from './taxId';

describe('M7-3a tax ID helpers', () => {
  it('accepts 9 digits with or without dashes', () => {
    expect(normaliseTaxId('123-45-6789')).toBe('123456789');
    expect(normaliseTaxId('12-3456789')).toBe('123456789');
    expect(normaliseTaxId(' 123456789 ')).toBe('123456789');
  });

  it('rejects anything that is not 9 digits', () => {
    expect(normaliseTaxId('12345678')).toBeNull();
    expect(normaliseTaxId('1234567890')).toBeNull();
    expect(normaliseTaxId('12345678a')).toBeNull();
    expect(normaliseTaxId('123 45 6789')).toBeNull();
    expect(normaliseTaxId('')).toBeNull();
  });

  it('masks by type and only ever shows the last four digits', () => {
    expect(maskTaxId('ssn', '1234')).toBe('***-**-1234');
    expect(maskTaxId('ein', '1234')).toBe('**-***1234');
    expect(maskTaxId(null, '1234')).toBe('***-**-1234');
    expect(maskTaxId('ein', null)).toBeNull();
  });
});
