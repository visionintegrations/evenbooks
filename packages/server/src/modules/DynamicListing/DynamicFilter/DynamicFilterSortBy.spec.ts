import { DynamicFilterSortBy } from './DynamicFilterSortBy';

describe('DynamicFilterSortBy', () => {
  it('orders equal values by id, so pages never repeat or skip a row', () => {
    const model = {
      tableName: 'contacts',
      getField: () => ({ column: 'display_name', fieldType: 'text' }),
    };
    const sort = new DynamicFilterSortBy('display_name', 'asc');
    sort.setModel(model as any);
    const orderBy = jest.fn();

    sort.buildQuery()({ orderBy } as any);
    expect(orderBy.mock.calls).toEqual([
      ['contacts.display_name', 'ASC'],
      ['contacts.id', 'ASC'],
    ]);
  });
});
