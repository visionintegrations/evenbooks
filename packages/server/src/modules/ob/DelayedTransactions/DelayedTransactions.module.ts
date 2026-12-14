import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { SaleInvoicesModule } from '@/modules/SaleInvoices/SaleInvoices.module';
import { ObTimeModule } from '../Time/Time.module';
import { ObBillablesModule } from '@/modules/ob/Billables/Billables.module';
import { ObDelayedTransaction } from './models/ObDelayedTransaction.model';
import { ObDelayedTransactionLine } from './models/ObDelayedTransactionLine.model';
import { DelayedTransactionsService } from './DelayedTransactions.service';
import { DelayedInvoicesService } from './DelayedInvoices.service';
import { DelayedInvoiceLinkSubscriber } from './DelayedInvoiceLink.subscriber';
import {
  ObDelayedInvoicesController,
  ObDelayedTransactionsController,
} from './DelayedTransactions.controller';

const models = [
  RegisterTenancyModel(ObDelayedTransaction),
  RegisterTenancyModel(ObDelayedTransactionLine),
];

/**
 * Evenbooks B3: delayed charges and delayed credits.
 * See docs/evenbooks/design/b3-delayed-charges-statements.md.
 */
@Module({
  imports: [
    TenancyModule,
    SaleInvoicesModule,
    ObTimeModule,
    ObBillablesModule,
    ...models,
  ],
  controllers: [ObDelayedTransactionsController, ObDelayedInvoicesController],
  providers: [
    DelayedTransactionsService,
    DelayedInvoicesService,
    DelayedInvoiceLinkSubscriber,
  ],
  exports: [...models],
})
export class ObDelayedTransactionsModule {}
