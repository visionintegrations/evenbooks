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
import { TransactionsLockingGuard } from '@/modules/TransactionsLocking/guards/TransactionsLockingGuard';
import { TransactionsLockingRepository } from '@/modules/TransactionsLocking/TransactionsLockingRepository';
import { ObFxRatesController, ObFxSettingsController } from './Fx.controller';

const models = [
  RegisterTenancyModel(ObExchangeRate),
  RegisterTenancyModel(ObMultiCurrencyFlag),
  RegisterTenancyModel(Contact),
  RegisterTenancyModel(Account),
  RegisterTenancyModel(AccountTransaction),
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

/** Evenbooks M8-FX slice 1a: rates, multi-currency switch, request checks. See docs/evenbooks/design/m8-fx-multi-currency.md. */
@Module({
  imports: [TenancyModule, SettingsModule, ...models],
  controllers: [ObFxRatesController, ObFxSettingsController],
  providers: [
    ExchangeRateResolver,
    FxRatesService,
    FxSettingsService,
    FxRequestCheckService,
    FxSiblingPaymentsSubscriber,
    FxRecurringSubscriber,
    TransactionsLockingGuard,
    TransactionsLockingRepository,
    { provide: APP_INTERCEPTOR, useClass: FxRequestInterceptor },
  ],
  exports: [ExchangeRateResolver, FxSettingsService],
})
export class ObFxModule implements OnModuleInit {
  onModuleInit() {
    registerBaseCurrencyLocks();
  }
}
