import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { SaleInvoicesModule } from '@/modules/SaleInvoices/SaleInvoices.module';
import { ObPaymentsModule } from '../Payments/Payments.module';
import { ObEstimatesModule } from '../Estimates/Estimates.module';
import { ObStatementsModule } from '../Statements/Statements.module';
import { PublicInvoicesService } from './PublicInvoices.service';
import { CustomerPortalService } from './CustomerPortal.service';
import { CustomerPortalLinksService } from './CustomerPortalLinks.service';
import { PortalLinksSubscriber } from './PortalLinks.subscriber';
import { InvoiceShareGuardSubscriber } from './InvoiceShareGuard.subscriber';
import { ObInvoiceLinkModule } from './InvoiceLink.module';
import {
  ObCustomerPortalLinksController,
  ObPublicInvoicesController,
  ObPublicPortalController,
} from './Portal.controller';

/**
 * Evenbooks M7a/M7b: public (token) routes for shared invoices and the customer portal, portal
 * links, link revocation, and the invoice email link. See docs/evenbooks/design/m7-portal-payments.md.
 */
@Module({
  imports: [
    TenancyModule,
    SaleInvoicesModule,
    ObPaymentsModule,
    ObEstimatesModule,
    ObStatementsModule,
    ObInvoiceLinkModule,
  ],
  controllers: [
    ObPublicInvoicesController,
    ObCustomerPortalLinksController,
    ObPublicPortalController,
  ],
  providers: [
    InjectSystemModel(PaymentLink),
    PublicInvoicesService,
    CustomerPortalService,
    CustomerPortalLinksService,
    PortalLinksSubscriber,
    InvoiceShareGuardSubscriber,
  ],
})
export class ObPortalModule {}
