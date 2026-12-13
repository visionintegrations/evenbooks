import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { CustomersModule } from '@/modules/Customers/Customers.module';
import { VendorsModule } from '@/modules/Vendors/Vendors.module';
import { ItemsModule } from '@/modules/Items/Items.module';
import { SaleInvoicesModule } from '@/modules/SaleInvoices/SaleInvoices.module';
import { SaleEstimatesModule } from '@/modules/SaleEstimates/SaleEstimates.module';
import { ObExternalId } from './models/ObExternalId.model';
import { ExternalIdsService } from './ExternalIds.service';
import { IntegrationsUpsertService } from './IntegrationsUpsert.service';
import { ExternalIdsSubscriber } from './ExternalIds.subscriber';
import { IntegrationsController } from './Integrations.controller';

/**
 * Evenbooks A6: integration API: stable external ids and upsert-by-external-id.
 * See docs/evenbooks/design/a6-search-integration.md.
 */
@Module({
  imports: [
    TenancyModule,
    RegisterTenancyModel(ObExternalId),
    CustomersModule,
    VendorsModule,
    ItemsModule,
    SaleInvoicesModule,
    SaleEstimatesModule,
  ],
  controllers: [IntegrationsController],
  providers: [
    ExternalIdsService,
    IntegrationsUpsertService,
    ExternalIdsSubscriber,
  ],
  exports: [ExternalIdsService],
})
export class ObIntegrationsModule {}
