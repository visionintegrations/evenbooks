import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Knex } from 'knex';
import { events } from '@/common/events/events';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { isInvoiceShareable } from './InvoiceShareGuard';

/**
 * Evenbooks M7e (B1): the upstream `POST /sale-invoices/:id/generate-link` (classic UI "Share link")
 * may not make a public link for a draft or voided invoice.
 */
@Injectable()
export class InvoiceShareGuardSubscriber {
  constructor(
    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,
  ) {}

  @OnEvent(events.saleInvoice.onPublicLinkGenerating, { suppressErrors: false })
  async onPublicLinkGenerating({
    saleInvoiceId,
    trx,
  }: {
    saleInvoiceId: number;
    trx?: Knex.Transaction;
  }) {
    const invoice = await this.saleInvoiceModel()
      .query(trx)
      .findById(saleInvoiceId);
    if (!(await isInvoiceShareable(invoice as any))) {
      throw new ServiceError(
        'INVOICE_NOT_SHAREABLE',
        'Only a sent invoice that is not voided can be shared.',
      );
    }
  }
}
