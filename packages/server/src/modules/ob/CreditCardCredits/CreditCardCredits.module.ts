import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { Contact } from '@/modules/Contacts/models/Contact';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { ReconciliationLinksModule } from '@/modules/ob/BankFeed/ReconciliationLinks.module';
import { ObCreditCardCredit } from './models/ObCreditCardCredit.model';
import { ObCreditCardCreditLine } from './models/ObCreditCardCreditLine.model';
import { CreditCardCreditsService } from './CreditCardCredits.service';
import { ObCreditCardCreditsController } from './CreditCardCredits.controller';

const models = [
  RegisterTenancyModel(ObCreditCardCredit),
  RegisterTenancyModel(ObCreditCardCreditLine),
  RegisterTenancyModel(Contact),
  RegisterTenancyModel(AccountTransaction),
];

/**
 * Evenbooks M8 P2: credit card credits. See docs/evenbooks/design/m8-p2-money-movement.md.
 * The bank-feed match type lives in ob/BankFeed (CreditCardCreditMatchType).
 */
@Module({
  imports: [TenancyModule, LedgerModule, ReconciliationLinksModule, ...models],
  controllers: [ObCreditCardCreditsController],
  providers: [
    CreditCardCreditsService,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
  ],
})
export class ObCreditCardCreditsModule {}
