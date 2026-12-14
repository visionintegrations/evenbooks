import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { FeaturesModule } from '@/modules/Features/Features.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { SalesTaxFeatureGuard } from '@/modules/TaxRates/SalesTaxFeatureGuard';
import {
  ObTaxAgency,
  ObTaxFiling,
  ObTaxPayment,
  ObTaxRateAgency,
  ObTaxRateComponent,
} from './models/ObSalesTax.models';
import { SalesTaxService } from './SalesTax.service';
import { TaxRateSyncSubscriber } from './TaxRateSync.subscriber';
import { SalesTaxPeriodLock } from './SalesTaxPeriodLock';
import { SalesTaxPeriodLockSubscriber } from './SalesTaxPeriodLock.subscriber';
import { ObSalesTaxController } from './SalesTax.controller';

const models = [
  RegisterTenancyModel(ObTaxAgency),
  RegisterTenancyModel(ObTaxRateAgency),
  RegisterTenancyModel(ObTaxRateComponent),
  RegisterTenancyModel(ObTaxFiling),
  RegisterTenancyModel(ObTaxPayment),
];

/**
 * Evenbooks C2: sales tax agencies, combined rates, liability report, filing periods and
 * tax payments. See docs/evenbooks/design/c2-sales-tax.md.
 */
@Module({
  imports: [TenancyModule, LedgerModule, FeaturesModule, ...models],
  controllers: [ObSalesTaxController],
  providers: [
    SalesTaxService,
    TaxRateSyncSubscriber,
    SalesTaxPeriodLock,
    SalesTaxPeriodLockSubscriber,
    SalesTaxFeatureGuard,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
  ],
})
export class ObSalesTaxModule {}
