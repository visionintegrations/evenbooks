import { forwardRef, Module } from '@nestjs/common';
import { CreateInvoiceCheckoutSession } from './CreateInvoiceCheckoutSession';
import { GetPaymentLinkInvoicePdf } from './GetPaymentLinkInvoicePdf';
import { PaymentLinksApplication } from './PaymentLinksApplication';
import { PaymentLinksController } from './PaymentLinks.controller';
import { InjectSystemModel } from '../System/SystemModels/SystemModels.module';
import { PaymentLink } from './models/PaymentLink';
import { StripePaymentModule } from '../StripePayment/StripePayment.module';
import { SaleInvoicesModule } from '../SaleInvoices/SaleInvoices.module';
import { GetInvoicePaymentLinkMetadata } from './GetInvoicePaymentLinkMetadata';
import { TenancyModule } from '../Tenancy/Tenancy.module';
import { AuthModule } from '../Auth/Auth.module';
import { PaymentLinkAccessService } from '../ob/Portal/PaymentLinkAccess.service';
import { ObMemberAccessModule } from '../ob/MemberAccess/MemberAccess.module';
import { ObTenantSuspensionModule } from '../ob/TenantSuspension/TenantSuspension.module';

const models = [InjectSystemModel(PaymentLink)];

@Module({
  imports: [
    TenancyModule,
    AuthModule,
    ObTenantSuspensionModule,
    ObMemberAccessModule,
    forwardRef(() => StripePaymentModule),
    forwardRef(() => SaleInvoicesModule),
  ],
  providers: [
    ...models,
    PaymentLinkAccessService,
    CreateInvoiceCheckoutSession,
    GetPaymentLinkInvoicePdf,
    PaymentLinksApplication,
    GetInvoicePaymentLinkMetadata,
  ],
  controllers: [PaymentLinksController],
  exports: [...models, PaymentLinksApplication],
})
export class PaymentLinksModule {}
