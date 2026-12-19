import {
  SystemCompaniesService,
  companyCreatedAt,
} from './SystemCompanies.service';

const query = (rows: any[]) => {
  const chain: any = {};
  for (const m of [
    'select',
    'count',
    'min',
    'max',
    'where',
    'whereNotNull',
    'groupBy',
    'orderBy',
  ]) {
    chain[m] = jest.fn(() => chain);
  }
  chain.then = (resolve: any) => resolve(rows);
  return { query: () => chain } as any;
};

describe('companyCreatedAt', () => {
  it('uses the earliest date there is', () => {
    expect(
      companyCreatedAt(null, '2026-03-02T00:00:00Z', new Date('2026-01-05')),
    ).toEqual(new Date('2026-01-05'));
  });

  it('is null when there is no date', () => {
    expect(companyCreatedAt(null, undefined, '', 'nonsense')).toBeNull();
  });
});

describe('SystemCompaniesService creation date', () => {
  const build = (
    tenants: any[],
    members: any[],
    users: any[],
    plans: any[] = [],
  ) =>
    new SystemCompaniesService(
      query(tenants),
      query([]),
      query(members),
      query([]),
      query(users),
      query(plans),
      { findAll: async () => new Map() } as any,
      { countByTenant: async () => new Map() } as any,
    );

  it('falls back to the membership row, the first user, then the subscription', async () => {
    const service = build(
      [
        { id: 1, createdAt: null },
        { id: 2, createdAt: null },
        { id: 3, createdAt: null },
        { id: 4, createdAt: new Date('2026-01-01') },
        { id: 5, createdAt: null },
      ],
      [
        { tenantId: 1, total: 1, firstAt: new Date('2026-02-01') },
        { tenantId: 4, total: 1, firstAt: new Date('2026-05-01') },
      ],
      [{ tenantId: 2, firstAt: new Date('2026-03-01') }],
      [{ tenantId: 5, firstAt: new Date('2026-04-01') }],
    );
    const rows = await service.list();
    expect(rows.map((row) => row.createdAt)).toEqual([
      new Date('2026-02-01'),
      new Date('2026-03-01'),
      null,
      new Date('2026-01-01'),
      new Date('2026-04-01'),
    ]);
  });
});
