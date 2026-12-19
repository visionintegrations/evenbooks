import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { CustomerPortalService } from './CustomerPortal.service';

/**
 * Evenbooks M7b: every portal read is scoped to the link's customer. Another customer's invoice, a
 * draft or a voided invoice answers 404 (no existence oracle), a deactivated customer's link stops
 * working, and the statement range is checked before any PDF is built.
 */
type Call = { m: string; args: unknown[] };

const chain = (result: unknown, calls: Call[]) => {
  const b: any = {};
  for (const m of [
    'findById',
    'findOne',
    'where',
    'whereIn',
    'whereNotNull',
    'withGraphFetched',
    'orderBy',
    'limit',
  ])
    b[m] = jest.fn((...args: unknown[]) => {
      calls.push({ m, args });
      return b;
    });
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const TOKEN = 'x'.repeat(43);

const build = (opts: {
  customer?: unknown;
  invoice?: unknown;
  voided?: boolean;
}) => {
  const invoiceCalls: Call[] = [];
  const company = { enter: jest.fn() };
  const publicInvoices = {
    invoiceView: jest.fn(() => Promise.resolve({ ok: true })),
    startPayment: jest.fn(() => Promise.resolve({ redirectUrl: 'r' })),
  };
  const statements = { preview: jest.fn(() => Promise.resolve({})) };
  const s = new CustomerPortalService(
    company as any,
    {
      getTenantMetadata: () =>
        Promise.resolve({ timezone: 'UTC', baseCurrency: 'USD' }),
    } as any,
    { get: () => 'https://books.example' } as any,
    publicInvoices as any,
    {} as any,
    statements as any,
    { pdf: () => Promise.resolve(Buffer.from('pdf')) } as any,
    {} as any,
    { isVoided: () => Promise.resolve(!!opts.voided) } as any,
    (() => ({
      query: () =>
        chain(
          'invoice' in opts ? opts.invoice : { id: 3, customerId: 4 },
          invoiceCalls,
        ),
    })) as any,
    (() => ({ query: () => chain(undefined, []) })) as any,
    (() => ({
      query: () =>
        chain('customer' in opts ? opts.customer : { id: 4, active: true }, []),
    })) as any,
    {
      query: () =>
        chain(
          {
            id: 9,
            tenantId: 1,
            resourceType: 'ObCustomerPortal',
            resourceId: 4,
            expiryAt: null,
          },
          [],
        ),
    } as any,
    { query: () => chain({ id: 1, organizationId: 'org-1' }, []) } as any,
  );
  return { s, company, invoiceCalls, publicInvoices, statements };
};

const status = async (p: Promise<unknown>) => {
  const e = await p.catch((err) => err);
  expect(e).toBeInstanceOf(ServiceError);
  return (e as ServiceError).getStatus();
};

describe('CustomerPortalService scoping', () => {
  it('reads an invoice only through the link customer, sent invoices only', async () => {
    const { s, company, invoiceCalls, publicInvoices } = build({});
    await s.invoice(TOKEN, 3);
    expect(company.enter).toHaveBeenCalledWith(
      { id: 1, organizationId: 'org-1' },
      expect.any(Function),
    );
    expect(invoiceCalls).toContainEqual({
      m: 'where',
      args: ['customerId', 4],
    });
    expect(invoiceCalls).toContainEqual({
      m: 'whereNotNull',
      args: ['deliveredAt'],
    });
    expect(publicInvoices.invoiceView).toHaveBeenCalled();
  });

  it('another customer’s (or a draft) invoice is 404', async () => {
    const { s } = build({ invoice: undefined });
    expect(await status(s.invoice(TOKEN, 3))).toBe(HttpStatus.NOT_FOUND);
  });

  it('a voided invoice is 404 and cannot be paid', async () => {
    const { s, publicInvoices } = build({ voided: true });
    expect(await status(s.invoice(TOKEN, 3))).toBe(HttpStatus.NOT_FOUND);
    expect(
      await status(
        s.payInvoice(TOKEN, 3, { amount: '1', method: 'card' } as any, null),
      ),
    ).toBe(HttpStatus.NOT_FOUND);
    expect(publicInvoices.startPayment).not.toHaveBeenCalled();
  });

  it('a deactivated customer’s link is 404', async () => {
    const { s } = build({ customer: { id: 4, active: false } });
    expect(await status(s.summary(TOKEN))).toBe(HttpStatus.NOT_FOUND);
  });

  it('portal payments return to the portal invoice page', async () => {
    const { s, publicInvoices } = build({});
    await s.payInvoice(TOKEN, 3, { amount: '1', method: 'card' } as any, null);
    const urls = (publicInvoices.startPayment.mock.calls[0] as any[])[4];
    expect(urls.returnUrl('ref')).toBe(
      `https://books.example/portal/${TOKEN}/invoices/3?payment=ref`,
    );
  });

  it('refuses a statement range over 24 months with 400, before building it', async () => {
    const { s, statements } = build({});
    expect(
      await status(
        s.statementPdf(TOKEN, { from: '2020-01-01', to: '2026-01-01' }),
      ),
    ).toBe(HttpStatus.BAD_REQUEST);
    expect(statements.preview).not.toHaveBeenCalled();
  });

  it('builds a transaction statement for the link customer', async () => {
    const { s, statements } = build({});
    await s.statementPdf(TOKEN, { from: '2026-01-01', to: '2026-03-31' });
    expect(statements.preview).toHaveBeenCalledWith(4, {
      statementType: 'transaction',
      startDate: '2026-01-01',
      endDate: '2026-03-31',
      statementDate: '2026-03-31',
    });
  });
});
