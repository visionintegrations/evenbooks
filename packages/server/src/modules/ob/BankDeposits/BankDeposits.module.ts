import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { PaymentsReceivedModule } from '@/modules/PaymentReceived/PaymentsReceived.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { Contact } from '@/modules/Contacts/models/Contact';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { ObBankDeposit } from './models/ObBankDeposit.model';
import { ObBankDepositLine } from './models/ObBankDepositLine.model';
import { BankDepositsService } from './BankDeposits.service';
import { UndepositedFundsService } from './UndepositedFunds.service';
import { CustomerCreditsService } from './CustomerCredits.service';
import { DepositedTransactionGuardSubscriber } from './DepositedTransactionGuard.subscriber';
import {
  ObBankDepositsController,
  ObCustomerCreditsController,
  ObUndepositedFundsController,
} from './BankDeposits.controller';
import { ObFxModule } from '../Fx/Fx.module';
import { ReconciliationLinksModule } from '@/modules/ob/BankFeed/ReconciliationLinks.module';

const models = [
  RegisterTenancyModel(ObBankDeposit),
  RegisterTenancyModel(ObBankDepositLine),
  RegisterTenancyModel(Contact),
  RegisterTenancyModel(AccountTransaction),
];

/**
 * Evenbooks A5: Undeposited Funds, bank deposits and unapplied customer payments.
 * See docs/evenbooks/design/a5-undeposited-funds.md.
 */
@Module({
  imports: [
    TenancyModule,
    LedgerModule,
    SettingsModule,
    PaymentsReceivedModule,
    ObFxModule,
    ReconciliationLinksModule,
    ...models,
  ],
  controllers: [
    ObUndepositedFundsController,
    ObBankDepositsController,
    ObCustomerCreditsController,
  ],
  providers: [
    BankDepositsService,
    UndepositedFundsService,
    CustomerCreditsService,
    DepositedTransactionGuardSubscriber,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
  ],
  exports: [
    UndepositedFundsService,
    DepositedTransactionGuardSubscriber,
    CustomerCreditsService,
  ],
})
export class ObBankDepositsModule {}
