import { HttpStatus } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PublicInvoicesService } from './PublicInvoices.service';

/**
 * PR #43 review: an invoice share link shows only a sent, not-voided invoice (as the customer portal
 * does). A draft or voided invoice is 404, whatever link points at it.
 */
const build = (inv: { deliveredAt: string | null } | null, voided = false) => {
  const query: any = {};
  query.findById = jest.fn(() => query);
  query.withGraphFetched = jest.fn(() => query);
  query.then = (ok: any, ko: any) =>
    Promise.resolve(inv ? { id: 3, ...inv } : undefined).then(ok, ko);
  const s = new PublicInvoicesService(
    { set: jest.fn() } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { isVoided: jest.fn(() => Promise.resolve(voided)) } as any,
    (() => ({ query: () => query })) as any,
    (() => ({})) as any,
    {} as any,
    {} as any,
    {} as any,
  );
  jest
    .spyOn(s as any, 'resolve')
    .mockResolvedValue({ id: 9, tenantId: 1, resourceId: 3 });
  return s;
};

const notFound = async (s: PublicInvoicesService) => {
  const err = await (s as any).linkedInvoice('tok').catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ServiceError);
  expect(err.getStatus()).toBe(HttpStatus.NOT_FOUND);
};

describe('PublicInvoicesService.linkedInvoice', () => {
  it('returns a sent, open invoice', async () => {
    const s = build({ deliveredAt: '2026-01-10 00:00:00' });
    const { invoice } = await (s as any).linkedInvoice('tok');
    expect(invoice.id).toBe(3);
  });

  it('is 404 for a draft invoice', () =>
    notFound(build({ deliveredAt: null })));

  it('is 404 for an invoice voided after the link was made', () =>
    notFound(build({ deliveredAt: '2026-01-10 00:00:00' }, true)));

  it('is 404 for a missing invoice', () => notFound(build(null)));
});
