import { ObSearchService } from './ObSearch.service';
import { OB_ENTITY_DEFS } from './ObEntityTypes';

describe('ObSearchService.search', () => {
  const service = new ObSearchService(() => {
    throw new Error('no db in unit tests');
  });
  const searched: string[] = [];

  beforeEach(() => {
    searched.length = 0;
    jest
      .spyOn(service, 'searchType')
      .mockImplementation(async (def, _q, _amount, limit) => {
        searched.push(def.type);
        return Array.from({ length: limit }, (_, i) => ({
          type: def.type,
          id: i + 1,
          title: `${def.type} ${i + 1}`,
          subtitle: null,
          amount: null,
          date: null,
          matchedOn: 'name',
          score: def.type === 'invoice' ? 100 : 50,
        }));
      });
  });

  it('searches only the types the caller can view', async () => {
    const can = (action: string, subject: string) =>
      action === 'View' &&
      [
        OB_ENTITY_DEFS.customer.subject,
        OB_ENTITY_DEFS.invoice.subject,
      ].includes(subject as any);
    const res = await service.search(
      { q: 'smith', types: 'customer,invoice,bill' },
      can,
    );

    expect(searched.sort()).toEqual(['customer', 'invoice']);
    expect(res.searchedTypes).toEqual(['customer', 'invoice']);
    expect(res.skippedTypes).toEqual(['bill']);
    expect(res.results.every((r) => r.type !== 'bill')).toBe(true);
  });

  it('returns nothing when no type is viewable', async () => {
    const res = await service.search({ q: 'smith' }, () => false);
    expect(searched).toEqual([]);
    expect(res.results).toEqual([]);
    expect(res.skippedTypes.length).toBe(13);
  });

  it('merges, ranks and caps to the limit', async () => {
    const res = await service.search(
      { q: 'x', types: 'customer,invoice', limit: '3' },
      () => true,
    );
    expect(res.results).toHaveLength(3);
    expect(res.results.every((r) => r.type === 'invoice')).toBe(true);
  });

  it('rejects an empty query before touching the database', async () => {
    await expect(service.search({ q: ' ' }, () => true)).rejects.toThrow(
      /Enter text/,
    );
    expect(searched).toEqual([]);
  });
});
