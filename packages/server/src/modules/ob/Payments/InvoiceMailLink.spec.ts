import {
  InvoicePaymentsService,
  OB_INVOICE_LINK_TYPE,
} from './InvoicePayments.service';

/**
 * Evenbooks M7b: the invoice email button opens our public invoice page. A still-valid share link is
 * reused across sends (no new token per email), and the button invites payment only when the invoice
 * can actually be paid online.
 */
const build = (opts: {
  existing?: { linkId: string } | null;
  provider?: boolean;
  currency?: string;
  options?: { card: boolean; bank: boolean };
  baseUrl?: string;
}) => {
  const inserted: unknown[] = [];
  const linkQuery = () => {
    const q: any = {};
    for (const m of ['where', 'whereIn', 'orderBy', 'delete'])
      q[m] = jest.fn(() => q);
    q.first = jest.fn(() => Promise.resolve(opts.existing ?? undefined));
    q.insert = jest.fn((row: unknown) => {
      inserted.push(row);
      return Promise.resolve(row);
    });
    q.then = (ok: any, ko: any) => Promise.resolve(0).then(ok, ko);
    return q;
  };
  const paymentLinkModel = {
    query: linkQuery,
    transaction: (work: (trx: unknown) => unknown) => work({}),
  };
  const provider = { id: 'test', methods: () => ['card', 'bank'] };
  const s = new InvoicePaymentsService(
    {
      activeProvider: () =>
        Promise.resolve(opts.provider === false ? null : provider),
      read: () =>
        Promise.resolve({
          linkDays: 180,
          defaultCard: true,
          defaultBank: false,
          allowPartial: true,
        }),
    } as any,
    {
      getTenant: () => Promise.resolve({ id: 1 }),
      getTenantMetadata: () => Promise.resolve({ baseCurrency: 'USD' }),
    } as any,
    { get: () => opts.baseUrl ?? 'https://books.example' } as any,
    {} as any,
    (() => ({
      query: () => ({
        findById: () =>
          Promise.resolve({ id: 3, currencyCode: opts.currency ?? 'USD' }),
      }),
    })) as any,
    (() => ({
      query: () => ({
        findOne: () =>
          Promise.resolve(
            opts.options ? { ...opts.options, allowPartial: true } : undefined,
          ),
      }),
    })) as any,
    (() => ({})) as any,
    paymentLinkModel as any,
  );
  return { s, inserted };
};

describe('InvoicePaymentsService.mailLink', () => {
  const env = process.env.OB_PORTAL_BASE_URL;
  beforeEach(() => delete process.env.OB_PORTAL_BASE_URL);
  afterAll(() => {
    if (env !== undefined) process.env.OB_PORTAL_BASE_URL = env;
  });

  it('reuses a still-valid share link instead of making a new token', async () => {
    const { s, inserted } = build({ existing: { linkId: 'tok_existing' } });
    const link = await s.mailLink(3);
    expect(link?.url).toBe('https://books.example/invoice/tok_existing');
    expect(inserted).toHaveLength(0);
  });

  it('creates a share link when there is none', async () => {
    const { s, inserted } = build({ existing: null });
    const link = await s.mailLink(3);
    expect(inserted).toHaveLength(1);
    const row = inserted[0] as any;
    expect(row.resourceType).toBe(OB_INVOICE_LINK_TYPE);
    expect(row.resourceId).toBe(3);
    expect(row.tenantId).toBe(1);
    expect(link?.url).toBe(`https://books.example/invoice/${row.linkId}`);
  });

  it('invites payment when the invoice can be paid online', async () => {
    const { s } = build({ existing: { linkId: 't' } });
    expect((await s.mailLink(3))?.payable).toBe(true);
  });

  it.each([
    ['no provider is enabled', { provider: false }],
    ['the invoice is not in the base currency', { currency: 'EUR' }],
    [
      'the invoice offers no online method',
      { options: { card: false, bank: false } },
    ],
  ])('does not invite payment when %s', async (_label, over) => {
    const { s } = build({ existing: { linkId: 't' }, ...(over as any) });
    expect((await s.mailLink(3))?.payable).toBe(false);
  });

  it('returns null without a public base URL (the upstream link is used)', async () => {
    const { s } = build({ existing: { linkId: 't' }, baseUrl: '' });
    expect(await s.mailLink(3)).toBeNull();
  });
});
