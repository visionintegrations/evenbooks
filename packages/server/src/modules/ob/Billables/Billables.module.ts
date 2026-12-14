import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { ObProjectsModule } from '@/modules/ob/Projects/Projects.module';
import { ObBillableCharge } from './models/ObBillableCharge.model';
import { BillableChargesService } from './BillableCharges.service';
import { BillableSettingsService } from './BillableSettings.service';
import { BillableInvoicesService } from './BillableInvoices.service';
import { BillableSourceSubscriber } from './BillableSource.subscriber';
import { BillableInvoiceLinkSubscriber } from './BillableInvoiceLink.subscriber';
import {
  ObBillableChargesController,
  ObBillableSettingsController,
} from './Billables.controller';

const models = [RegisterTenancyModel(ObBillableCharge)];

/**
 * Evenbooks M7-3b: billable expense lines with markup.
 * See docs/evenbooks/design/m7-po-1099-mileage.md (M7-3b).
 * Invoice create/edit goes through the B3 wrapper (`/ob/sale-invoices`), which calls
 * BillableInvoicesService.
 */
@Module({
  // ObProjectsModule provides the time activity model for the shared invoice project check.
  imports: [TenancyModule, ObProjectsModule, ...models],
  controllers: [ObBillableChargesController, ObBillableSettingsController],
  providers: [
    BillableChargesService,
    BillableSettingsService,
    BillableInvoicesService,
    BillableSourceSubscriber,
    BillableInvoiceLinkSubscriber,
  ],
  exports: [...models, BillableInvoicesService, BillableChargesService],
})
export class ObBillablesModule {}
