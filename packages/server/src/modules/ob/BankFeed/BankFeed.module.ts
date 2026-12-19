import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { BankingTransactionsModule } from '@/modules/BankingTransactions/BankingTransactions.module';
import { BankingCategorizeModule } from '@/modules/BankingCategorize/BankingCategorize.module';
import { BankingMatchingModule } from '@/modules/BankingMatching/BankingMatching.module';
import { BankingTransactionsRegonizeModule } from '@/modules/BankingTranasctionsRegonize/BankingTransactionsRegonize.module';
import { BankRulesModule } from '@/modules/BankRules/BankRules.module';
import { BankingReconciliationModule } from '@/modules/BankingReconciliation/BankingReconciliation.module';
import { AuditLogsModule } from '@/modules/EE/AuditLogs/AuditLogs.module';
import { ObDimensionsModule } from '@/modules/ob/Dimensions/Dimensions.module';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { ObBankDeposit } from '@/modules/ob/BankDeposits/models/ObBankDeposit.model';
import { ObCreditCardCredit } from '@/modules/ob/CreditCardCredits/models/ObCreditCardCredit.model';
import { ObBankFeedImport } from './models/ObBankFeedImport.model';
import { ObBankFeedLine } from './models/ObBankFeedLine.model';
import { ObBankFeedPosting } from './models/ObBankFeedPosting.model';
import { ObBankFeedPostingLine } from './models/ObBankFeedPostingLine.model';
import { ObBankRuleSettings } from './models/ObBankRuleSettings.model';
import {
  BillPaymentMatchType,
  PaymentReceivedMatchType,
} from './PaymentMatchType.service';
import { CashflowMatchType } from './CashflowMatchType.service';
import { ExpenseMatchType } from './ExpenseMatchType.service';
import { MatchedPaymentGuardSubscriber } from './MatchedPaymentGuard.subscriber';
import { BankFeedCommonService } from './BankFeedCommon.service';
import { BankFeedImportService } from './BankFeedImport.service';
import { BankFeedPostingService } from './BankFeedPosting.service';
import { BankFeedQueryService } from './BankFeedQuery.service';
import { BankFeedRulesApplier } from './BankFeedRulesApplier.service';
import { BankRuleSettingsService } from './BankRuleSettings.service';
import { BankDepositMatchType } from './BankDepositMatchType.service';
import { CreditCardCreditMatchType } from './CreditCardCreditMatchType.service';
import { ReconcileExtrasService } from './ReconcileExtras.service';
import { BankFeedUncategorizeSubscriber } from './BankFeedUncategorize.subscriber';
import { ReconcileAuditSubscriber } from './ReconcileAudit.subscriber';
import { UndoReversalSubscriber } from './UndoReversal.subscriber';
import { ObVoidModule } from '../Void/Void.module';
import { FileProvider } from './providers/FileProvider';
import { PlaidProvider } from './providers/PlaidProvider';
import { BankFeedProviderRegistry } from './providers/BankFeedProviderRegistry';
import {
  ObBankFeedController,
  ObBankRulesController,
  ObReconciliationsController,
} from './BankFeed.controller';

const models = [
  RegisterTenancyModel(ObBankFeedImport),
  RegisterTenancyModel(ObBankFeedLine),
  RegisterTenancyModel(ObBankFeedPosting),
  RegisterTenancyModel(ObBankFeedPostingLine),
  RegisterTenancyModel(ObBankRuleSettings),
  RegisterTenancyModel(ObBankDeposit),
  RegisterTenancyModel(ObCreditCardCredit),
];

/**
 * Evenbooks C1: bank feed (file import, provider seam, add / split / transfer / match, rules) and
 * reconcile additions, on top of the engine banking modules. See docs/evenbooks/design/c1-bank-feed.md.
 */
@Module({
  imports: [
    TenancyModule,
    LedgerModule,
    SettingsModule,
    BankingTransactionsModule,
    BankingCategorizeModule,
    BankingMatchingModule,
    BankingTransactionsRegonizeModule,
    BankRulesModule,
    BankingReconciliationModule,
    AuditLogsModule,
    ObDimensionsModule,
    ObVoidModule,
    ...models,
  ],
  controllers: [
    ObBankFeedController,
    ObBankRulesController,
    ObReconciliationsController,
  ],
  providers: [
    BankFeedCommonService,
    BankFeedImportService,
    BankFeedPostingService,
    BankFeedQueryService,
    BankFeedRulesApplier,
    BankRuleSettingsService,
    BankDepositMatchType,
    CreditCardCreditMatchType,
    BillPaymentMatchType,
    PaymentReceivedMatchType,
    CashflowMatchType,
    ExpenseMatchType,
    MatchedPaymentGuardSubscriber,
    ReconcileExtrasService,
    BankFeedUncategorizeSubscriber,
    ReconcileAuditSubscriber,
    UndoReversalSubscriber,
    FileProvider,
    PlaidProvider,
    BankFeedProviderRegistry,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
  ],
})
export class ObBankFeedModule {}
