import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { ObBankDepositsModule } from '../BankDeposits/BankDeposits.module';
import { ObCustomerDeposit } from './models/ObCustomerDeposit.model';
import { ObCustomerDepositAllocation } from './models/ObCustomerDepositAllocation.model';
import { CustomerDepositsService } from './CustomerDeposits.service';
import { CustomerDepositInvoiceGuardSubscriber } from './CustomerDepositInvoiceGuard.subscriber';
import { CustomerDepositsUndepositedSource } from './CustomerDepositsUndepositedSource';
import {
  ObCustomerDepositAllocationsController,
  ObCustomerDepositsController,
} from './CustomerDeposits.controller';
import { ReconciliationLinksModule } from '@/modules/ob/BankFeed/ReconciliationLinks.module';

const models = [
  RegisterTenancyModel(ObCustomerDeposit),
  RegisterTenancyModel(ObCustomerDepositAllocation),
];

/**
 * Evenbooks B1: customer deposits and retainers held as a liability, applied to invoices
 * or refunded. See docs/evenbooks/design/b1-deposits-retainers.md.
 */
@Module({
  imports: [
    TenancyModule,
    LedgerModule,
    ObBankDepositsModule,
    ReconciliationLinksModule,
    ...models,
  ],
  controllers: [
    ObCustomerDepositsController,
    ObCustomerDepositAllocationsController,
  ],
  providers: [
    CustomerDepositsService,
    CustomerDepositInvoiceGuardSubscriber,
    CustomerDepositsUndepositedSource,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
  ],
})
export class ObCustomerDepositsModule {}
