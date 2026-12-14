import { describe, expect, it } from 'vitest';
import { matchLabel, referenceTypeLabel } from './labels';

describe('banking labels', () => {
  it('names the one document a line was matched to, not the payment the engine created', () => {
    expect(matchLabel([{ label: 'Invoice INV-2001' }, { label: null }])).toBe('Matched · Invoice INV-2001');
  });

  it('counts named records, or every record when none is named', () => {
    expect(matchLabel([{ label: 'Bill 1' }, { label: 'Bill 2' }])).toBe('Matched · 2 records');
    expect(matchLabel([{}])).toBe('Matched · 1 record');
  });

  it('uses QuickBooks words for engine types', () => {
    expect(referenceTypeLabel('SaleInvoice')).toBe('Invoice');
    expect(referenceTypeLabel('SomeNewType')).toBe('Some New Type');
  });
});
