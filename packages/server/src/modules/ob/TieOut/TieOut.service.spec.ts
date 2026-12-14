import { mappingTarget } from './TieOut.service';

describe('M3 tie-out mapping target ids', () => {
  it('passes through undefined (clear) and null (no record)', () => {
    expect(mappingTarget(undefined, 'account_id')).toBeUndefined();
    expect(mappingTarget(null, 'account_id')).toBeNull();
  });

  it('accepts positive whole numbers, also as strings', () => {
    expect(mappingTarget(4, 'account_id')).toBe(4);
    expect(mappingTarget('12', 'contact_id')).toBe(12);
  });

  it.each([['abc'], [''], [1.5], [0], [-2], [NaN], [{}], [true]])(
    'rejects %p with a 400 validation error',
    (value) => {
      let e: any;
      try {
        mappingTarget(value, 'account_id');
      } catch (x) {
        e = x;
      }
      expect(e?.errorType).toBe('TIEOUT_MAPPING_TARGET_INVALID');
      expect(e?.getStatus()).toBe(400);
    },
  );
});
