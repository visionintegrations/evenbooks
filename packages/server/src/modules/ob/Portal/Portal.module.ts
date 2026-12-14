import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { SaleInvoicesModule } from '@/modules/SaleInvoices/SaleInvoices.module';
import { ObPaymentsModule } from '../Payments/Payments.module';
import { PublicInvoicesService } from './PublicInvoices.service';
import { ObPublicInvoicesController } from './Portal.controller';

/**
 * Evenbooks M7a: public (token) routes for shared invoices. M7b adds the customer portal here.
 * See docs/evenbooks/design/m7-portal-payments.md.
 */
@Module({
  imports: [TenancyModule, SaleInvoicesModule, ObPaymentsModule],
  controllers: [ObPublicInvoicesController],
  providers: [InjectSystemModel(PaymentLink), PublicInvoicesService],
})
export class ObPortalModule {}
