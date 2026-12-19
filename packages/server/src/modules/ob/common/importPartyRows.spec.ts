import { inheritParty } from './importPartyRows';

const inherit = (rows: Array<[unknown, unknown]>) =>
  inheritParty(
    rows.map(([no, vendorId]) => ({ no, vendorId })),
    'no',
    'vendorId',
  ).map((row) => row.vendorId);

describe('inheritParty', () => {
  it('fills a blank vendor from the nearest row above with the same number', () => {
    expect(
      inherit([
        ['1', 'A'],
        ['1', ''],
        ['1', 'B'],
        ['2', 'C'],
        ['1', undefined],
        ['1', 'A'],
        ['1', ' '],
      ]),
    ).toEqual(['A', 'A', 'B', 'C', 'B', 'A', 'A']);
  });

  it('keeps the vendor blank without a row above of the same document', () => {
    expect(
      inherit([
        ['1', ''],
        ['1', 'A'],
        ['2', ''],
        ['', ''],
      ]),
    ).toEqual(['', 'A', '', '']);
  });
});
