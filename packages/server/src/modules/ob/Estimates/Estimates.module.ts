import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { ObTenantSuspensionModule } from '@/modules/ob/TenantSuspension/TenantSuspension.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { InjectSystemModel } from '@/modules/System/SystemModels/SystemModels.module';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { SaleInvoicesModule } from '@/modules/SaleInvoices/SaleInvoices.module';
import { ConvertSaleEstimate } from '@/modules/SaleEstimates/commands/ConvetSaleEstimate.service';
import { ObEstimateResponse } from './models/ObEstimateResponse.model';
import { ObEstimateMemo } from './models/ObEstimateMemo.model';
import { ObEstimateInvoice } from './models/ObEstimateInvoice.model';
import { ObEstimateInvoiceLine } from './models/ObEstimateInvoiceLine.model';
import { EstimateLinksService } from './EstimateLinks.service';
import { EstimateMemoService } from './EstimateMemo.service';
import { EstimateLinksSubscriber } from './EstimateLinks.subscriber';
import { EstimateStatusService } from './EstimateStatus.service';
import { ProgressInvoicingService } from './ProgressInvoicing.service';
import { ObFxModule } from '../Fx/Fx.module';
import {
  ObEstimatesController,
  ObInvoiceEstimateController,
  ObPublicEstimatesController,
} from './Estimates.controller';

const models = [
  RegisterTenancyModel(ObEstimateResponse),
  RegisterTenancyModel(ObEstimateInvoice),
  RegisterTenancyModel(ObEstimateInvoiceLine),
  RegisterTenancyModel(ObEstimateMemo),
];

/**
 * Evenbooks B2: estimate statuses, customer e-acceptance, the estimate -> invoice conversion
 * fix and progress invoicing. See docs/evenbooks/design/b2-estimates.md.
 */
@Module({
  imports: [
    TenancyModule,
    ObTenantSuspensionModule,
    SaleInvoicesModule,
    ObFxModule,
    ...models,
  ],
  controllers: [
    ObEstimatesController,
    ObInvoiceEstimateController,
    ObPublicEstimatesController,
  ],
  providers: [
    InjectSystemModel(PaymentLink),
    ConvertSaleEstimate,
    EstimateLinksService,
    EstimateLinksSubscriber,
    EstimateMemoService,
    EstimateStatusService,
    ProgressInvoicingService,
  ],
  // M7b: the customer portal shows and answers estimates through B2's rules.
  exports: [EstimateStatusService],
})
export class ObEstimatesModule {}
