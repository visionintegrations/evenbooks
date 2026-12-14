import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { InvoicePaymentsService } from '../Payments/InvoicePayments.service';
import { OB_DOCUMENT_VOIDED_EVENT } from '../Void/Void.events';
import { CustomerPortalLinksService } from './CustomerPortalLinks.service';

/**
 * Evenbooks M7b: public links stop working when what they show goes away. A voided or deleted
 * invoice loses its share link; a deactivated or deleted customer loses its portal link. The links
 * live in the system database, so a rollback of the tenant transaction leaves them revoked (the
 * safe side: the user can share again).
 */
@Injectable()
export class PortalLinksSubscriber {
  constructor(
    private readonly invoicePayments: InvoicePaymentsService,
    private readonly portalLinks: CustomerPortalLinksService,
  ) {}

  @OnEvent(OB_DOCUMENT_VOIDED_EVENT, { suppressErrors: false })
  async onDocumentVoided({
    descriptor,
    documentId,
  }: {
    descriptor: { type: string };
    documentId: number;
  }) {
    if (descriptor?.type !== 'SaleInvoice') return;
    await this.invoicePayments.revokeShareLink(documentId);
  }

  @OnEvent(events.saleInvoice.onDeleted, { suppressErrors: false })
  async onInvoiceDeleted({ saleInvoiceId }: { saleInvoiceId: number }) {
    await this.invoicePayments.revokeShareLink(saleInvoiceId);
  }

  @OnEvent(events.contacts.onInactivated, { suppressErrors: false })
  async onContactInactivated({
    contactId,
    contact,
  }: {
    contactId: number;
    contact?: { contactService?: string };
  }) {
    if (contact?.contactService !== 'customer') return;
    await this.portalLinks.revokePortalLink(contactId);
  }

  @OnEvent(events.customers.onDeleted, { suppressErrors: false })
  async onCustomerDeleted({ customerId }: { customerId: number }) {
    await this.portalLinks.revokePortalLink(customerId);
  }
}
