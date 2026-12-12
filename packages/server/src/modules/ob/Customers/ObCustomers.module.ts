import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { ARAgingSummaryRepository } from '@/modules/FinancialStatements/modules/ARAgingSummary/ARAgingSummaryRepository';
import { ObPaymentTerm } from './models/ObPaymentTerm.model';
import { ObCustomerProfile } from './models/ObCustomerProfile.model';
import { PaymentTermsService } from './PaymentTerms.service';
import { CustomerProfilesService } from './CustomerProfiles.service';
import { CustomerRollupReportsService } from './CustomerRollupReports.service';
import { ObCustomersSubscriber } from './ObCustomers.subscriber';
import {
  ObCustomerProfilesController,
  ObCustomerReportsController,
  ObPaymentTermsController,
} from './ObCustomers.controller';

const models = [
  RegisterTenancyModel(ObPaymentTerm),
  RegisterTenancyModel(ObCustomerProfile),
];

/**
 * Evenbooks A4 (customers): payment terms, sub-customers, tax exemption, credit limit.
 * See docs/evenbooks/design/a4-customer-terms.md.
 */
@Module({
  imports: [TenancyModule, ...models],
  controllers: [
    ObPaymentTermsController,
    ObCustomerProfilesController,
    ObCustomerReportsController,
  ],
  providers: [
    PaymentTermsService,
    CustomerProfilesService,
    CustomerRollupReportsService,
    ObCustomersSubscriber,
    ARAgingSummaryRepository,
  ],
  exports: [PaymentTermsService, CustomerProfilesService],
})
export class ObCustomersModule {}
