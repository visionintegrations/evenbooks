import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import {
  UNDEPOSITED_FUNDS_SLUG,
  UndepositedFundsService,
} from '../BankDeposits/UndepositedFunds.service';
import { PaymentProviderRegistry } from './providers/PaymentProviderRegistry';
import { PAYMENT_ERRORS } from './Payments.rules';
import { FEE_ERRORS } from './Payments.fees';
import { UpdatePaymentsSettingsDto } from './dtos/Payments.dto';

export const PAYMENTS_SETTINGS_GROUP = 'ob_payments';
export const DEFAULT_LINK_DAYS = 180;

/** Deposit accounts an online payment may land in (besides Undeposited Funds). */
const DEPOSIT_ACCOUNT_TYPES = ['bank', 'cash', 'other-current-asset'];
/** M7d (D1): accounts a processing fee may post to. */
const FEE_ACCOUNT_TYPES = ['expense', 'other-expense'];
export const PAYMENT_FEE_ACCOUNT_SLUG = 'ob-payment-processing-fees';

export interface PaymentsSettings {
  provider: string | null;
  depositAccountId: number | null;
  /** M7d: where processing fees post; null = the seeded "Payment processing fees" account. */
  feeAccountId: number | null;
  defaultCard: boolean;
  defaultBank: boolean;
  allowPartial: boolean;
  linkDays: number;
}

const asBool = (v: unknown, fallback: boolean) =>
  v === undefined || v === null || v === ''
    ? fallback
    : v === true || v === 1 || v === '1' || v === 'true';

const asId = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Evenbooks M7a: Settings -> Payments (engine settings store, group `ob_payments`). */
@Injectable()
export class PaymentsSettingsService {
  constructor(
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: (
      trx?: Knex.Transaction,
    ) => Promise<SettingsStore>,
    private readonly registry: PaymentProviderRegistry,
    private readonly undepositedFunds: UndepositedFundsService,
    private readonly tenancyContext: TenancyContext,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  async read(trx?: Knex.Transaction): Promise<PaymentsSettings> {
    const store = await this.settingsStore(trx);
    const get = (key: string) =>
      store.get({ group: PAYMENTS_SETTINGS_GROUP, key });
    const days = Number(get('link_days'));
    return {
      provider: get('provider') || null,
      depositAccountId: asId(get('deposit_account_id')),
      feeAccountId: asId(get('fee_account_id')),
      defaultCard: asBool(get('default_card'), true),
      defaultBank: asBool(get('default_bank'), true),
      allowPartial: asBool(get('allow_partial'), true),
      linkDays:
        Number.isInteger(days) && days > 0 && days <= 3650
          ? days
          : DEFAULT_LINK_DAYS,
    };
  }

  /** The provider used for new checkouts: the configured one if enabled, else the first enabled one. */
  async activeProvider(trx?: Knex.Transaction) {
    const settings = await this.read(trx);
    const enabled = this.registry.list().filter((p) => p.isEnabled());
    return (
      enabled.find((p) => p.id === settings.provider) || enabled[0] || null
    );
  }

  async getSettings() {
    const settings = await this.read();
    const active = await this.activeProvider();
    const uf = await this.undepositedFunds.findAccount();
    const depositAccountId = settings.depositAccountId ?? uf?.id ?? null;
    const account = depositAccountId
      ? await this.accountModel().query().findById(depositAccountId)
      : null;
    const feeAccount = settings.feeAccountId
      ? await this.accountModel().query().findById(settings.feeAccountId)
      : await this.accountModel()
          .query()
          .findOne('slug', PAYMENT_FEE_ACCOUNT_SLUG);
    return {
      providers: this.registry.list().map((p) => ({
        id: p.id,
        label: p.label,
        enabled: p.isEnabled(),
        methods: p.methods(),
      })),
      provider: active?.id ?? null,
      enabled: !!active,
      depositAccountId,
      depositAccountName: account?.name ?? null,
      feeAccountId: feeAccount?.id ?? null,
      feeAccountName: feeAccount?.name ?? null,
      defaultCard: settings.defaultCard,
      defaultBank: settings.defaultBank,
      allowPartial: settings.allowPartial,
      linkDays: settings.linkDays,
    };
  }

  async updateSettings(dto: UpdatePaymentsSettingsDto) {
    if (dto.depositAccountId !== undefined && dto.depositAccountId !== null) {
      await this.assertDepositAccount(dto.depositAccountId);
    }
    if (dto.feeAccountId !== undefined && dto.feeAccountId !== null) {
      await this.assertFeeAccount(dto.feeAccountId);
    }
    if (dto.provider) {
      const provider = this.registry.get(dto.provider);
      if (!provider) {
        throw new ServiceError(
          PAYMENT_ERRORS.PROVIDER_NOT_FOUND,
          'Unknown payment provider.',
        );
      }
    }
    const store = await this.settingsStore();
    const set = (key: string, value: unknown) =>
      store.set({ group: PAYMENTS_SETTINGS_GROUP, key, value });
    if (dto.provider !== undefined) set('provider', dto.provider || '');
    if (dto.depositAccountId !== undefined) {
      set('deposit_account_id', dto.depositAccountId ?? '');
    }
    if (dto.feeAccountId !== undefined) {
      set('fee_account_id', dto.feeAccountId ?? '');
    }
    if (dto.defaultCard !== undefined) set('default_card', !!dto.defaultCard);
    if (dto.defaultBank !== undefined) set('default_bank', !!dto.defaultBank);
    if (dto.allowPartial !== undefined) {
      set('allow_partial', !!dto.allowPartial);
    }
    if (dto.linkDays !== undefined) set('link_days', dto.linkDays);
    await store.save();
    return this.getSettings();
  }

  /** The deposit account for a new online payment: the configured one, else Undeposited Funds. */
  async depositAccountId(trx?: Knex.Transaction): Promise<number> {
    const settings = await this.read(trx);
    if (settings.depositAccountId) {
      const account = await this.accountModel()
        .query(trx)
        .findById(settings.depositAccountId);
      if (account) return account.id;
    }
    const uf = await this.undepositedFunds.ensureAccount(trx);
    return uf.id;
  }

  /**
   * M7d (D1): the account processing fees post to: the configured one (checked again, it may have
   * changed), else "Payment processing fees", created on first use.
   */
  async feeAccount(trx?: Knex.Transaction): Promise<Account> {
    const settings = await this.read(trx);
    if (settings.feeAccountId) {
      return this.assertFeeAccount(settings.feeAccountId, trx);
    }
    const found = await this.accountModel()
      .query(trx)
      .findOne('slug', PAYMENT_FEE_ACCOUNT_SLUG);
    if (found) return found;
    const meta = await this.tenancyContext.getTenantMetadata();
    return this.accountModel()
      .query(trx)
      .insertAndFetch({
        name: 'Payment processing fees',
        slug: PAYMENT_FEE_ACCOUNT_SLUG,
        accountType: 'expense',
        code: null,
        description: 'Fees charged by the online payment provider.',
        active: true,
        index: 1,
        predefined: false,
        currencyCode: meta?.baseCurrency,
      } as any);
  }

  /** An expense or other expense account in the base currency. */
  private async assertFeeAccount(
    accountId: number,
    trx?: Knex.Transaction,
  ): Promise<Account> {
    const account = await this.accountModel().query(trx).findById(accountId);
    const meta = await this.tenancyContext.getTenantMetadata();
    if (
      !account ||
      !FEE_ACCOUNT_TYPES.includes(account.accountType) ||
      (!!meta?.baseCurrency && account.currencyCode !== meta.baseCurrency)
    ) {
      throw new ServiceError(
        FEE_ERRORS.FEE_ACCOUNT_INVALID,
        'Choose an expense account in the home currency for processing fees.',
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
    return account;
  }

  /** Undeposited Funds, or a bank / cash / other current asset account in the base currency. */
  private async assertDepositAccount(accountId: number) {
    const account = await this.accountModel().query().findById(accountId);
    const meta = await this.tenancyContext.getTenantMetadata();
    const ok =
      account &&
      (account.slug === UNDEPOSITED_FUNDS_SLUG ||
        DEPOSIT_ACCOUNT_TYPES.includes(account.accountType)) &&
      (!meta?.baseCurrency || account.currencyCode === meta.baseCurrency);
    if (!ok) {
      throw new ServiceError(
        PAYMENT_ERRORS.DEPOSIT_ACCOUNT_INVALID,
        'Choose Undeposited Funds or a bank, cash or other current asset account in the home currency.',
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}
