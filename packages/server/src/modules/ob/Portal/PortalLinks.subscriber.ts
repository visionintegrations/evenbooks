import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { runAfterTransaction } from '@/modules/Tenancy/TenancyDB/TransactionsHooks';
import { InvoicePaymentsService } from '../Payments/InvoicePayments.service';
import { OB_DOCUMENT_VOIDED_EVENT } from '../Void/Void.events';
import { CustomerPortalLinksService } from './CustomerPortalLinks.service';

/**
 * Evenbooks M7b: public links stop working when what they show goes away. A voided or deleted
 * invoice loses its share link; a deactivated or deleted customer loses its portal link. The links
 * live in the system database, out of reach of a rollback of the tenant transaction. Voiding revokes
 * at once (the safe side: the user can share again). Deleting revokes after the commit, because
 * checking a bulk delete deletes the documents too and rolls that back.
 */
@Injectable()
export class PortalLinksSubscriber {
  private readonly logger = new Logger(PortalLinksSubscriber.name);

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
  onInvoiceDeleted({
    saleInvoiceId,
    trx,
  }: {
    saleInvoiceId: number;
    trx?: Knex.Transaction;
  }) {
    this.revokeAfterCommit(trx, () =>
      this.invoicePayments.revokeShareLink(saleInvoiceId),
    );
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
  onCustomerDeleted({
    customerId,
    trx,
  }: {
    customerId: number;
    trx?: Knex.Transaction;
  }) {
    this.revokeAfterCommit(trx, () =>
      this.portalLinks.revokePortalLink(customerId),
    );
  }

  /** The delete is saved by then, so a failure is logged. */
  private revokeAfterCommit(
    trx: Knex.Transaction | undefined,
    revoke: () => Promise<unknown>,
  ) {
    runAfterTransaction(trx, async () => {
      try {
        await revoke();
      } catch (error) {
        this.logger.error(
          'Could not remove the public link of a deleted record.',
          error?.stack,
        );
      }
    });
  }
}
