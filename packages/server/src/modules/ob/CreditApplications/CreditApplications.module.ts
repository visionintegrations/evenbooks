import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { PaymentsReceivedModule } from '@/modules/PaymentReceived/PaymentsReceived.module';
import { BillPaymentsModule } from '@/modules/BillPayments/BillPayments.module';
import { CreditNotesApplyInvoiceModule } from '@/modules/CreditNotesApplyInvoice/CreditNotesApplyInvoice.module';
import { VendorCreditApplyBillsModule } from '@/modules/VendorCreditsApplyBills/VendorCreditApplyBills.module';
import { ObBankDepositsModule } from '@/modules/ob/BankDeposits/BankDeposits.module';
import { CreditApplicationsService } from './CreditApplications.service';
import { ObCreditApplicationsController } from './CreditApplications.controller';

/**
 * Evenbooks P4b (D5): Receive payment and Pay bills with credits, in one transaction each.
 * See docs/evenbooks/design/p4-credits-paid-at-sale.md.
 */
@Module({
  imports: [
    TenancyModule,
    PaymentsReceivedModule,
    BillPaymentsModule,
    CreditNotesApplyInvoiceModule,
    VendorCreditApplyBillsModule,
    ObBankDepositsModule,
  ],
  controllers: [ObCreditApplicationsController],
  providers: [CreditApplicationsService],
})
export class ObCreditApplicationsModule {}
