import { Module } from '@nestjs/common';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { BankReconciliation } from '@/modules/BankingReconciliation/models/BankReconciliation';
import { BankReconciliationTransaction } from '@/modules/BankingReconciliation/models/BankReconciliationTransaction';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { ReconciliationLinksService } from './ReconciliationLinks.service';

/** Holds no other module, so any module that voids documents can import it. */
@Module({
  imports: [
    RegisterTenancyModel(AccountTransaction),
    RegisterTenancyModel(BankReconciliation),
    RegisterTenancyModel(BankReconciliationTransaction),
  ],
  providers: [ReconciliationLinksService],
  exports: [ReconciliationLinksService],
})
export class ReconciliationLinksModule {}
