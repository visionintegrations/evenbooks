import { buildColumnFilters } from './ProfitLossByDimension.service';

describe('buildColumnFilters (P&L by Class)', () => {
  const options = [
    { id: 3, name: 'Events' },
    { id: 4, name: 'Retail' },
  ];

  it('builds one column per option, Not specified and Total', () => {
    const columns = buildColumnFilters(1, options, null);

    expect(columns.map((c) => [c.key, c.label])).toEqual([
      ['option_3', 'Events'],
      ['option_4', 'Retail'],
      ['not_specified', 'Not specified'],
      ['total', 'Total'],
    ]);
    expect(columns[0].filter).toEqual({
      optionIds: [3],
      unassignedCategoryIds: [],
    });
    expect(columns[2].filter).toEqual({
      optionIds: [],
      unassignedCategoryIds: [1],
    });
    expect(columns[3].filter).toBeNull();
  });

  it('keeps a filter on another dimension and drops same-category options', () => {
    const columns = buildColumnFilters(1, options, {
      optionIds: [3, 7], // 3 is a class (grouped), 7 a location
      unassignedCategoryIds: [1],
    });

    expect(columns[1].filter).toEqual({
      optionIds: [7, 4],
      unassignedCategoryIds: [],
    });
    expect(columns[3].filter).toEqual({
      optionIds: [7],
      unassignedCategoryIds: [],
    });
  });
});
