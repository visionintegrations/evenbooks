import { Logger } from '@nestjs/common';
import { ObInvoiceMailLinkProvider } from './InvoiceLinkProvider';

/** Evenbooks M7b: the invoice email button label, and a fallback that never blocks the email. */
describe('ObInvoiceMailLinkProvider', () => {
  const make = (mailLink: () => Promise<unknown>) =>
    new ObInvoiceMailLinkProvider({ mailLink } as any);

  it('says "Pay invoice" when the invoice can be paid online', async () => {
    const p = make(() => Promise.resolve({ url: 'u', payable: true }));
    expect(await p.invoiceMailLink(1)).toEqual({
      url: 'u',
      label: 'Pay invoice',
    });
  });

  it('says "View invoice" otherwise', async () => {
    const p = make(() => Promise.resolve({ url: 'u', payable: false }));
    expect(await p.invoiceMailLink(1)).toEqual({
      url: 'u',
      label: 'View invoice',
    });
  });

  it('gives "no button" on any error (never the public upstream link)', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const p = make(async () => {
      throw new Error('system db down');
    });
    expect(await p.invoiceMailLink(1)).toEqual({ hideButton: true });
  });

  it('falls back to the upstream link (null) only when mailLink says so', async () => {
    const p = make(() => Promise.resolve(null));
    expect(await p.invoiceMailLink(1)).toBeNull();
  });

  it('hides the button for a draft or voided invoice (no link)', async () => {
    const p = make(() => Promise.resolve({ url: null, payable: false }));
    expect(await p.invoiceMailLink(1)).toEqual({ hideButton: true });
  });
});
