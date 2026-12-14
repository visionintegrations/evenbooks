import { Global, Module } from '@nestjs/common';
import { ObPaymentsModule } from '../Payments/Payments.module';
import {
  OB_INVOICE_LINK_PROVIDER,
  ObInvoiceMailLinkProvider,
} from './InvoiceLinkProvider';

/**
 * Evenbooks M7b: global so the upstream SaleInvoices module can inject `OB_INVOICE_LINK_PROVIDER`
 * (optionally) without importing an Evenbooks module.
 */
@Global()
@Module({
  imports: [ObPaymentsModule],
  providers: [
    { provide: OB_INVOICE_LINK_PROVIDER, useClass: ObInvoiceMailLinkProvider },
  ],
  exports: [OB_INVOICE_LINK_PROVIDER],
})
export class ObInvoiceLinkModule {}
