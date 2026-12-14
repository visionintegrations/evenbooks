import { SendSaleInvoiceMailCommon } from '@/modules/SaleInvoices/commands/SendInvoiceInvoiceMailCommon.service';

/**
 * PR #43 review: emailing a draft or voided invoice still sends (no crash), without the button, and
 * never falls back to the upstream payment link (which would make that invoice public).
 */
const build = (obLink: unknown) => {
  const getMailTemplate = jest.fn(() => Promise.resolve('<html/>'));
  const generatePaymentLink = jest.fn(() =>
    Promise.resolve({ link: 'https://upstream/link' }),
  );
  const s = new SendSaleInvoiceMailCommon(
    {
      getSaleInvoice: () => Promise.resolve({ customer: { displayName: 'C' } }),
    } as any,
    {
      getCommonFormatArgs: () => Promise.resolve({}),
      formatMailOptions: (o: any) => Promise.resolve(o),
    } as any,
    { getMailTemplate } as any,
    { generatePaymentLink } as any,
    (() => ({})) as any,
    { invoiceMailLink: () => Promise.resolve(obLink) } as any,
  );
  return { s, getMailTemplate, generatePaymentLink };
};

describe('SendSaleInvoiceMailCommon with the Evenbooks link provider', () => {
  it('uses the Evenbooks link and label', async () => {
    const { s, getMailTemplate } = build({
      url: 'https://p/1',
      label: 'Pay invoice',
    });
    await s.formatInvoiceMailOptions(1, { message: 'm' } as any);
    expect(getMailTemplate).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        viewInvoiceButtonUrl: 'https://p/1',
        viewInvoiceButtonLabel: 'Pay invoice',
      }),
    );
  });

  it('sends without a button for a draft or voided invoice', async () => {
    const { s, getMailTemplate, generatePaymentLink } = build({
      hideButton: true,
    });
    const res = await s.formatInvoiceMailOptions(1, { message: 'm' } as any);
    expect(res.message).toBe('<html/>');
    expect(generatePaymentLink).not.toHaveBeenCalled();
    expect(getMailTemplate).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ viewInvoiceButtonUrl: '' }),
    );
  });
});
