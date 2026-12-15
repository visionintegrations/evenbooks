import { Module } from '@nestjs/common';
import { RegisterTenancyModel } from '../Tenancy/TenancyModels/Tenancy.module';
import { Currency } from './models/Currency.model';
import { CreateCurrencyService } from './commands/CreateCurrency.service';
import { EditCurrencyService } from './commands/EditCurrency.service';
import { DeleteCurrencyService } from './commands/DeleteCurrency.service';
import { SeedInitialCurrenciesOnSetupSubsriber } from './subscribers/SeedInitialCurrenciesOnSetup.subscriber';
import { InitialCurrenciesSeedService } from './commands/InitialCurrenciesSeed.service';
import { CurrenciesApplication } from './CurrenciesApplication.service';
import { CurrenciesController } from './Currencies.controller';
import { TenancyModule } from '../Tenancy/Tenancy.module';
import { GetCurrenciesService } from './queries/GetCurrencies.service';
import { GetCurrencyService } from './queries/GetCurrency.service';
import { Contact } from '../Contacts/models/Contact';
import { Account } from '../Accounts/models/Account.model';

const models = [RegisterTenancyModel(Currency)];
// Evenbooks M8-FX: delete refuses a currency used by a contact or account.
const usageModels = [
  RegisterTenancyModel(Contact),
  RegisterTenancyModel(Account),
];

@Module({
  imports: [...models, ...usageModels, TenancyModule],
  exports: [...models],
  providers: [
    CreateCurrencyService,
    EditCurrencyService,
    DeleteCurrencyService,
    GetCurrenciesService,
    GetCurrencyService,
    CurrenciesApplication,
    InitialCurrenciesSeedService,
    SeedInitialCurrenciesOnSetupSubsriber,
  ],
  controllers: [CurrenciesController],
})
export class CurrenciesModule {}
