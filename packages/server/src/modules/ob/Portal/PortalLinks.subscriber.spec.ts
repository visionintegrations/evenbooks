import { PortalLinksSubscriber } from './PortalLinks.subscriber';

/** Evenbooks M7b: voiding an invoice turns off its share link (KNOWN_ISSUES M7a follow-up). */
describe('PortalLinksSubscriber', () => {
  const build = () => {
    const invoicePayments = {
      revokeShareLink: jest.fn(() => Promise.resolve()),
    };
    const portalLinks = { revokePortalLink: jest.fn(() => Promise.resolve()) };
    const s = new PortalLinksSubscriber(
      invoicePayments as any,
      portalLinks as any,
    );
    return { s, invoicePayments, portalLinks };
  };

  it('revokes the share link of a voided invoice', async () => {
    const { s, invoicePayments } = build();
    await s.onDocumentVoided({
      descriptor: { type: 'SaleInvoice' },
      documentId: 12,
    });
    expect(invoicePayments.revokeShareLink).toHaveBeenCalledWith(12);
  });

  it('ignores other voided documents', async () => {
    const { s, invoicePayments } = build();
    await s.onDocumentVoided({
      descriptor: { type: 'PaymentReceive' },
      documentId: 12,
    });
    expect(invoicePayments.revokeShareLink).not.toHaveBeenCalled();
  });

  it('revokes the share link of a deleted invoice', async () => {
    const { s, invoicePayments } = build();
    await s.onInvoiceDeleted({ saleInvoiceId: 5 });
    expect(invoicePayments.revokeShareLink).toHaveBeenCalledWith(5);
  });

  it('revokes the portal link of a deactivated customer, not of a vendor', async () => {
    const { s, portalLinks } = build();
    await s.onContactInactivated({
      contactId: 3,
      contact: { contactService: 'vendor' },
    });
    expect(portalLinks.revokePortalLink).not.toHaveBeenCalled();
    await s.onContactInactivated({
      contactId: 4,
      contact: { contactService: 'customer' },
    });
    expect(portalLinks.revokePortalLink).toHaveBeenCalledWith(4);
  });

  it('revokes the portal link of a deleted customer', async () => {
    const { s, portalLinks } = build();
    await s.onCustomerDeleted({ customerId: 8 });
    expect(portalLinks.revokePortalLink).toHaveBeenCalledWith(8);
  });
});
