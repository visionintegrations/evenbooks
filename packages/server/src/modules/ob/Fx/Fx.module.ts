import { Module, OnModuleInit } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { RegisterTenancyModel } from '@/modules/Tenancy/TenancyModels/Tenancy.module';
import { SettingsModule } from '@/modules/Settings/Settings.module';
import { Contact } from '@/modules/Contacts/models/Contact';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountTransaction } from '@/modules/Accounts/models/AccountTransaction.model';
import { preventMutateBaseCurrencyModels } from '@/common/decorators/LockMutateBaseCurrency.decorator';
import { ObExchangeRate } from './models/ObExchangeRate.model';
import { ObMultiCurrencyFlag } from './models/ObMultiCurrencyFlag.model';
import { ExchangeRateResolver } from './ExchangeRateResolver.service';
import { FxRatesService } from './FxRates.service';
import { FxSettingsService } from './FxSettings.service';
import { FxRequestCheckService } from './FxRequestCheck.service';
import { FxRequestInterceptor } from './FxRequest.interceptor';
import { FxSiblingPaymentsSubscriber } from './FxSiblingPayments.subscriber';
import { FxRecurringSubscriber } from './FxRecurring.subscriber';
import { FxExpenseDtoSubscriber } from './FxExpenseDto.subscriber';
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import {
  ObFxRatesController,
  ObFxReportsController,
  ObFxRevaluationsController,
  ObFxSettingsController,
} from './Fx.controller';
import { ObFxPaymentsController } from './FxPayments.controller';
import { FxPaymentsService } from './FxPayments.service';
import { FxPaymentResponseInterceptor } from './FxPaymentResponse.interceptor';
import { LedgerModule } from '@/modules/Ledger/Ledger.module';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { Bill } from '@/modules/Bills/models/Bill';
import { CreditNote } from '@/modules/CreditNotes/models/CreditNote';
import { VendorCredit } from '@/modules/VendorCredit/models/VendorCredit';
import { ObFxRevaluation } from './models/ObFxRevaluation.model';
import { FxRevaluationService } from './FxRevaluation.service';

const models = [
  RegisterTenancyModel(ObExchangeRate),
  RegisterTenancyModel(ObMultiCurrencyFlag),
  RegisterTenancyModel(Contact),
  RegisterTenancyModel(Account),
  RegisterTenancyModel(AccountTransaction),
  RegisterTenancyModel(ObFxRevaluation),
  RegisterTenancyModel(SaleInvoice),
  RegisterTenancyModel(Bill),
  RegisterTenancyModel(CreditNote),
  RegisterTenancyModel(VendorCredit),
];

/**
 * Evenbooks R6: models whose rows freeze the home currency. Any ledger entry
 * (every posting document writes one) or the multi-currency switch being on.
 * Registered in the upstream lock registry the Organization update checks.
 */
export const BASE_CURRENCY_LOCK_MODELS = {
  AccountTransaction,
  ObMultiCurrencyFlag,
} as const;

export const registerBaseCurrencyLocks = () => {
  for (const [name, model] of Object.entries(BASE_CURRENCY_LOCK_MODELS)) {
    preventMutateBaseCurrencyModels.set(name, model);
  }
};

/**
 * Evenbooks M8-FX: rates, multi-currency switch, request checks (slice 1a);
 * revaluation and gain/loss reports (slice 1b). See docs/evenbooks/design/m8-fx-multi-currency.md.
 */
@Module({
  imports: [TenancyModule, SettingsModule, LedgerModule, ...models],
  controllers: [
    ObFxRatesController,
    ObFxSettingsController,
    ObFxRevaluationsController,
    ObFxReportsController,
    ObFxPaymentsController,
  ],
  providers: [
    ExchangeRateResolver,
    FxRatesService,
    FxSettingsService,
    FxRequestCheckService,
    FxSiblingPaymentsSubscriber,
    FxRecurringSubscriber,
    FxExpenseDtoSubscriber,
    FxRevaluationService,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
    FxPaymentsService,
    { provide: APP_INTERCEPTOR, useClass: FxRequestInterceptor },
    { provide: APP_INTERCEPTOR, useClass: FxPaymentResponseInterceptor },
  ],
  exports: [ExchangeRateResolver, FxSettingsService],
})
export class ObFxModule implements OnModuleInit {
  onModuleInit() {
    registerBaseCurrencyLocks();
  }
}
