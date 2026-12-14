import { HttpStatus } from '@nestjs/common';
import { assertInvoicePublic, isInvoiceShareable } from './InvoiceShareGuard';
import { InvoiceShareGuardSubscriber } from './InvoiceShareGuard.subscriber';

/** Evenbooks M7e (B1): only a sent, not-voided invoice is shareable or served by a public link. */

/** An invoice whose `$knex()` answers the A1 voids lookup. */
const invoice = (
  over: Record<string, unknown>,
  voided: boolean | 'missing',
) => ({
  id: 9,
  deliveredAt: '2026-01-02 10:00:00',
  ...over,
  $knex: () => (table: string) => {
    expect(table).toBe('obDocumentVoids');
    const b: any = { where: () => b };
    b.first = async () => {
      if (voided === 'missing') {
        throw Object.assign(new Error('no table'), {
          code: 'ER_NO_SUCH_TABLE',
        });
      }
      return voided ? { id: 1 } : undefined;
    };
    return b;
  },
});

describe('isInvoiceShareable / assertInvoicePublic (M7e B1)', () => {
  it('accepts a sent, not-voided invoice', async () => {
    await expect(isInvoiceShareable(invoice({}, false) as any)).resolves.toBe(
      true,
    );
    await expect(
      assertInvoicePublic(invoice({}, false) as any),
    ).resolves.toBeUndefined();
  });

  it('treats a tenant without the A1 voids table as not voided', async () => {
    await expect(
      isInvoiceShareable(invoice({}, 'missing') as any),
    ).resolves.toBe(true);
  });

  it.each([
    ['a missing invoice', null],
    ['a draft', invoice({ deliveredAt: null }, false)],
    ['a voided invoice', invoice({}, true)],
  ])('answers 404 for %s', async (_label, inv) => {
    await expect(assertInvoicePublic(inv as any)).rejects.toMatchObject({
      httpStatus: HttpStatus.NOT_FOUND,
    });
  });
});

describe('InvoiceShareGuardSubscriber (M7e B1)', () => {
  const build = (inv: unknown) => {
    const query = { findById: jest.fn(() => Promise.resolve(inv)) };
    const model = jest.fn(() => ({ query: jest.fn(() => query) }));
    return new InvoiceShareGuardSubscriber(model as any);
  };

  it('lets a sent invoice get a link', async () => {
    await expect(
      build(invoice({}, false)).onPublicLinkGenerating({
        saleInvoiceId: 9,
      } as any),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['a draft', invoice({ deliveredAt: null }, false)],
    ['a voided invoice', invoice({}, true)],
  ])('refuses %s with 400 INVOICE_NOT_SHAREABLE', async (_label, inv) => {
    await expect(
      build(inv).onPublicLinkGenerating({ saleInvoiceId: 9 } as any),
    ).rejects.toMatchObject({
      errorType: 'INVOICE_NOT_SHAREABLE',
      httpStatus: HttpStatus.BAD_REQUEST,
    });
  });
});
