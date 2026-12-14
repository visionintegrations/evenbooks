import { HttpStatus, Logger } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PAYMENT_ERRORS } from '../Payments/Payments.rules';
import { PublicInvoicesService } from './PublicInvoices.service';

/**
 * M7a review fixes: the system-DB route row (how a webhook finds the tenant) is written right after
 * the provider checkout and before the customer gets the checkout URL; if it cannot be written, the
 * intent is marked failed and the customer gets an error. Online pay is refused when the
 * organization's base currency is unknown (the posting assumes exchange rate 1).
 */

type Call = { m: string; args: unknown[] };

const chain = (result: unknown, calls: Call[]) => {
  const b: any = {};
  for (const m of ['findById', 'where', 'whereIn', 'insert', 'patch'])
    b[m] = jest.fn((...args: unknown[]) => {
      calls.push({ m, args });
      return b;
    });
  b.resultSize = jest.fn(() => Promise.resolve(0));
  b.then = (ok: any, ko: any) => Promise.resolve(result).then(ok, ko);
  return b;
};

const invoice = {
  id: 3,
  invoiceNo: 'INV-1',
  customerId: 4,
  currencyCode: 'USD',
  dueAmount: 100,
  isDelivered: true,
};
const link = { id: 9, tenantId: 1, resourceId: 3 };

const build = (opts: { baseCurrency?: string; routeInsert?: () => any }) => {
  const order: string[] = [];
  const intentCalls: Call[] = [];
  const provider = {
    id: 'test',
    label: 'Test',
    methods: () => ['card', 'bank'],
    createCheckout: jest.fn(() => {
      order.push('checkout');
      return Promise.resolve({
        providerRef: 'ref_1',
        redirectUrl: 'https://pay.example/ref_1',
        expiresAt: new Date('2026-01-10T12:00:00Z'),
      });
    }),
  };
  const intentQuery = () => {
    const c = chain({ id: 7 }, intentCalls);
    const patch = c.patch;
    c.patch = jest.fn((...args: any[]) => {
      order.push(`intent.patch:${args[0]?.status}`);
      return patch(...args);
    });
    return c;
  };
  const routeModel = {
    query: () => ({
      insert: jest.fn(() => {
        order.push('route.insert');
        return opts.routeInsert ? opts.routeInsert() : Promise.resolve({});
      }),
    }),
  };
  const s = new PublicInvoicesService(
    { set: jest.fn() } as any,
    {
      getTenantMetadata: () =>
        Promise.resolve({
          baseCurrency: 'baseCurrency' in opts ? opts.baseCurrency : 'USD',
        }),
    } as any,
    { get: () => 'https://books.example' } as any,
    { activeProvider: () => Promise.resolve(provider) } as any,
    {
      effectiveOptions: () =>
        Promise.resolve({ card: true, bank: true, allowPartial: true }),
    } as any,
    {} as any,
    { isVoided: () => Promise.resolve(false) } as any,
    (() => ({})) as any,
    (() => ({ query: intentQuery })) as any,
    {} as any,
    routeModel as any,
    {} as any,
  );
  jest
    .spyOn(s as any, 'linkedInvoice')
    .mockResolvedValue({ link, invoice } as any);
  return { s, order, intentCalls, provider };
};

describe('PublicInvoicesService review fixes', () => {
  it('writes the route right after the checkout, before the intent goes pending', async () => {
    const { s, order } = build({});
    const res = await s.pay(
      'tok',
      { amount: '100', method: 'card' } as any,
      null,
    );
    expect(res.redirectUrl).toBe('https://pay.example/ref_1');
    const checkoutAt = order.indexOf('checkout');
    expect(order[checkoutAt + 1]).toBe('route.insert');
    expect(order.indexOf('intent.patch:pending')).toBeGreaterThan(
      checkoutAt + 1,
    );
  });

  it('a failed route insert marks the intent failed and returns an error, not the checkout URL', async () => {
    const { s, order } = build({
      routeInsert: () => Promise.reject(new Error('system db down')),
    });
    const err = await s
      .pay('tok', { amount: '100', method: 'card' } as any, null)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(order).toContain('intent.patch:failed');
    expect(order).not.toContain('intent.patch:pending');
  });

  it('logs the swallowed route-insert error', async () => {
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { s } = build({
      routeInsert: () => Promise.reject(new Error('system db down')),
    });
    await s
      .pay('tok', { amount: '100', method: 'card' } as any, null)
      .catch(() => undefined);
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('system db down'),
    );
    logged.mockRestore();
  });

  it('a provider checkout failure marks the intent failed and rethrows', async () => {
    const { s, order, provider } = build({});
    const boom = new Error('provider down');
    provider.createCheckout.mockImplementationOnce(() => Promise.reject(boom));
    await expect(
      s.pay('tok', { amount: '100', method: 'card' } as any, null),
    ).rejects.toBe(boom);
    expect(order).toContain('intent.patch:failed');
    expect(order).not.toContain('route.insert');
  });

  it('refuses online pay when the organization base currency is empty', async () => {
    const { s } = build({ baseCurrency: '' });
    const pay = await (s as any).payability(invoice);
    expect(pay.reason).toBe(PAYMENT_ERRORS.CURRENCY_UNSUPPORTED);
  });

  it('allows online pay in the base currency', async () => {
    const { s } = build({});
    const pay = await (s as any).payability(invoice);
    expect(pay.reason).toBeNull();
  });
});
