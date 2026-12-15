import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Contact } from '@/modules/Contacts/models/Contact';
import { Account } from '@/modules/Accounts/models/Account.model';
import {
  FX_ENABLED_KEY,
  FX_SETTINGS_GROUP,
} from './models/ObMultiCurrencyFlag.model';
import { fxError } from './fx.errors';
import { isFxFeedConfigured } from './currency-in-use';

export interface FxSettings {
  enabled: boolean;
  baseCurrency: string | null;
  /** Foreign contacts or accounts exist: the switch can no longer be turned off. */
  inUse: boolean;
  /** An exchange-rate feed (Open Exchange Rates app id) is configured; "get latest" is offered only then. */
  feedConfigured: boolean;
}

const isOn = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

/**
 * Evenbooks M8-FX R6: the company multi-currency switch (settings group
 * `ob_fx`). Off by default; once a foreign contact or account exists it
 * cannot be turned off.
 */
@Injectable()
export class FxSettingsService {
  constructor(
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: (
      trx?: Knex.Transaction,
    ) => Promise<SettingsStore>,
    private readonly tenancyContext: TenancyContext,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  async baseCurrency(): Promise<string | null> {
    const meta = await this.tenancyContext.getTenantMetadata();
    return meta?.baseCurrency ?? null;
  }

  async isEnabled(trx?: Knex.Transaction): Promise<boolean> {
    const store = await this.settingsStore(trx);
    return isOn(store.get({ group: FX_SETTINGS_GROUP, key: FX_ENABLED_KEY }));
  }

  /** True when any contact or account carries a currency other than the home currency. */
  async foreignInUse(base: string | null): Promise<boolean> {
    if (!base) return false;
    const [contact, account] = await Promise.all([
      this.contactModel()
        .query()
        .whereNotNull('currencyCode')
        .whereNot('currencyCode', base)
        .select('id')
        .first(),
      this.accountModel()
        .query()
        .whereNotNull('currencyCode')
        .whereNot('currencyCode', base)
        .select('id')
        .first(),
    ]);
    return !!contact || !!account;
  }

  async get(): Promise<FxSettings> {
    const base = await this.baseCurrency();
    const [enabled, inUse] = await Promise.all([
      this.isEnabled(),
      this.foreignInUse(base),
    ]);
    return {
      enabled,
      baseCurrency: base,
      inUse,
      feedConfigured: isFxFeedConfigured(),
    };
  }

  private async write(value: boolean) {
    const store = await this.settingsStore();
    store.set({
      group: FX_SETTINGS_GROUP,
      key: FX_ENABLED_KEY,
      value: value ? 'true' : 'false',
    });
    await store.save();
  }

  async enable(): Promise<FxSettings> {
    await this.write(true);
    return this.get();
  }

  async disable(): Promise<FxSettings> {
    const base = await this.baseCurrency();
    if (await this.foreignInUse(base)) {
      throw fxError(
        'MULTI_CURRENCY_IN_USE',
        'Multi-currency stays on: foreign-currency customers, vendors or accounts exist.',
      );
    }
    await this.write(false);
    return this.get();
  }
}
