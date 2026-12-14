import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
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
  delivered?: boolean;
  voided?: boolean;
  missing?: boolean;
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
          Promise.resolve(
            opts.missing
              ? undefined
              : {
                  id: 3,
                  currencyCode: opts.currency ?? 'USD',
                  isDelivered: opts.delivered ?? true,
                },
          ),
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
    { isVoided: () => Promise.resolve(!!opts.voided) } as any,
    { enabled: () => null } as any,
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

  it.each([
    ['a draft (never sent)', { delivered: false }],
    ['voided', { voided: true }],
  ])(
    'gives no link for %s invoice: the email goes out without the button',
    async (_label, over) => {
      const { s, inserted } = build({ existing: null, ...(over as any) });
      expect(await s.mailLink(3)).toEqual({ url: null, payable: false });
      expect(inserted).toHaveLength(0);
    },
  );

  it.each([
    ['a draft', { delivered: false }],
    ['a voided', { voided: true }],
  ])(
    'gives "no button" (not null, so no upstream link) for %s invoice even without a public base URL',
    async (_label, over) => {
      const { s, inserted } = build({ baseUrl: '', ...(over as any) });
      expect(await s.mailLink(3)).toEqual({ url: null, payable: false });
      expect(inserted).toHaveLength(0);
    },
  );

  it('does not reuse an existing link of a voided invoice', async () => {
    const { s } = build({ existing: { linkId: 'old' }, voided: true });
    expect((await s.mailLink(3))?.url).toBeNull();
  });
});

describe('InvoicePaymentsService.createShareLink', () => {
  it('shares a sent, open invoice', async () => {
    const { s, inserted } = build({});
    const res = await s.createShareLink(3, {});
    expect(inserted).toHaveLength(1);
    expect(res.token).toBe((inserted[0] as any).linkId);
  });

  it.each([
    ['a draft', { delivered: false }, 'PAYMENTS_INVOICE_NOT_SENT'],
    ['a voided', { voided: true }, 'PAYMENTS_INVOICE_VOIDED'],
  ])('refuses to share %s invoice (400)', async (_l, over, code) => {
    const { s, inserted } = build(over as any);
    const err = await s.createShareLink(3, {}).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.errorType).toBe(code);
    expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(inserted).toHaveLength(0);
  });
});

describe('InvoicePaymentsService.revokeInvoiceShareLink', () => {
  it('turns off the link of an existing invoice', async () => {
    const { s } = build({});
    await expect(s.revokeInvoiceShareLink(3)).resolves.toEqual({
      invoiceId: 3,
      revoked: true,
    });
  });

  it('answers 404 when the company has no such invoice', async () => {
    const { s } = build({ missing: true });
    const err = await s.revokeInvoiceShareLink(99).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.getStatus()).toBe(HttpStatus.NOT_FOUND);
  });
});
