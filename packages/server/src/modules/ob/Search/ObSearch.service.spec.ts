import { OB_ENTITY_TYPES } from './ObEntityTypes';
import {
  ObSearchService,
  SEARCH_CONCURRENCY,
  mapWithConcurrency,
} from './ObSearch.service';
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
    expect(res.skippedTypes.length).toBe(OB_ENTITY_TYPES.length);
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

describe('mapWithConcurrency', () => {
  it('never has more than the limit in flight and keeps order', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapWithConcurrency(
      [1, 2, 3, 4, 5, 6, 7],
      SEARCH_CONCURRENCY,
      async (n) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return n * 10;
      },
    );
    expect(out).toEqual([10, 20, 30, 40, 50, 60, 70]);
    expect(peak).toBe(SEARCH_CONCURRENCY);
  });
});
