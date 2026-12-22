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

  it('adds the id ascending after a descending custom sort, such as status', () => {
    const model = {
      tableName: 'bills',
      getField: () => ({
        column: 'status',
        fieldType: 'enumeration',
        sortCustomQuery: (q, role) => q.orderByRaw(`status ${role.order}`),
      }),
    };
    const sort = new DynamicFilterSortBy('status', 'desc');
    sort.setModel(model as any);
    const calls: string[] = [];
    const builder = {
      orderByRaw: (sql: string) => calls.push(sql),
      orderBy: (column: string, order: string) =>
        calls.push(`${column} ${order}`),
    };

    sort.buildQuery()(builder as any);
    expect(calls).toEqual(['status DESC', 'bills.id ASC']);
  });
});
