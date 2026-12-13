import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { DimensionSettingsService } from '@/modules/ob/Dimensions/DimensionSettings.service';
import type { Dimension } from '@/modules/ob/Dimensions/Dimensions.constants';
import type { ILedgerTrackingCategory } from '@/modules/Ledger/types/Ledger.types';
import { BankFeedError, bankFeedError } from './BankFeed.errors';

/** Accounts a bank feed can belong to (QuickBooks: bank and credit card accounts). */
export const FEED_ACCOUNT_TYPES = [
  ACCOUNT_TYPE.BANK,
  ACCOUNT_TYPE.CASH,
  ACCOUNT_TYPE.CREDIT_CARD,
];

/** Accounts a feed line can be transferred to/from (balance sheet, not A/R or A/P). */
export const TRANSFER_ACCOUNT_TYPES = [
  ACCOUNT_TYPE.CASH,
  ACCOUNT_TYPE.BANK,
  ACCOUNT_TYPE.CREDIT_CARD,
  ACCOUNT_TYPE.OTHER_CURRENT_ASSET,
  ACCOUNT_TYPE.FIXED_ASSET,
  ACCOUNT_TYPE.NON_CURRENT_ASSET,
  ACCOUNT_TYPE.TAX_PAYABLE,
  ACCOUNT_TYPE.OTHER_CURRENT_LIABILITY,
  ACCOUNT_TYPE.LOGN_TERM_LIABILITY,
  ACCOUNT_TYPE.NON_CURRENT_LIABILITY,
  ACCOUNT_TYPE.EQUITY,
];

const AR_AP = [ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE, ACCOUNT_TYPE.ACCOUNTS_PAYABLE];

@Injectable()
export class BankFeedCommonService {
  constructor(
    private readonly tenancyContext: TenancyContext,
    private readonly dimensions: DimensionSettingsService,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  public async baseCurrency(): Promise<string> {
    const meta = await this.tenancyContext.getTenantMetadata();
    return meta?.baseCurrency;
  }

  /** An active bank / cash / credit-card account in the base currency. */
  public async getFeedAccount(
    accountId: number,
    trx?: Knex.Transaction,
  ): Promise<Account> {
    const account = accountId
      ? await this.accountModel().query(trx).findById(accountId)
      : null;
    if (
      !account ||
      !account.active ||
      !FEED_ACCOUNT_TYPES.includes(account.accountType)
    ) {
      throw bankFeedError(BankFeedError.BANK_FEED_ACCOUNT_INVALID);
    }
    const base = await this.baseCurrency();
    if (account.currencyCode && base && account.currencyCode !== base) {
      throw bankFeedError(BankFeedError.BANK_FEED_CURRENCY_UNSUPPORTED);
    }
    return account;
  }

  /** Category accounts of an add/split: active, not the bank account, not A/R or A/P. */
  public async getCategoryAccounts(
    ids: number[],
    bankAccountId: number,
    trx?: Knex.Transaction,
  ): Promise<Account[]> {
    const unique = [...new Set(ids)];
    const accounts = unique.length
      ? await this.accountModel().query(trx).whereIn('id', unique)
      : [];
    if (
      accounts.length !== unique.length ||
      accounts.some(
        (a) =>
          !a.active || a.id === bankAccountId || AR_AP.includes(a.accountType),
      )
    ) {
      throw bankFeedError(BankFeedError.BANK_FEED_LINE_ACCOUNT_INVALID);
    }
    return accounts;
  }

  /** The other side of a transfer: an active balance sheet account other than the bank, A/R or A/P. */
  public async getTransferAccount(
    accountId: number,
    bankAccountId: number,
    trx?: Knex.Transaction,
  ): Promise<Account> {
    const account = accountId
      ? await this.accountModel().query(trx).findById(accountId)
      : null;
    if (
      !account ||
      !account.active ||
      account.id === bankAccountId ||
      !TRANSFER_ACCOUNT_TYPES.includes(account.accountType)
    ) {
      throw bankFeedError(BankFeedError.BANK_FEED_TRANSFER_ACCOUNT_INVALID);
    }
    const base = await this.baseCurrency();
    if (account.currencyCode && base && account.currencyCode !== base) {
      throw bankFeedError(BankFeedError.BANK_FEED_CURRENCY_UNSUPPORTED);
    }
    return account;
  }

  public isTransferTarget(account: Account | undefined | null): boolean {
    return !!account && FEED_ACCOUNT_TYPES.includes(account.accountType);
  }

  /**
   * A2 Class / Location option ids → ledger tracking categories. Throws the A2 error when the dimension
   * is turned off, BANK_FEED_SPLIT_LINE_INVALID when the option is not an active option of it.
   */
  public async trackingFor(
    classId?: number | null,
    locationId?: number | null,
    opts: { strict?: boolean } = { strict: true },
  ): Promise<ILedgerTrackingCategory[]> {
    const out: ILedgerTrackingCategory[] = [];
    if (opts.strict === false) {
      // Rebuilding stored rows (void): the tags were validated when posted; keep them even if the
      // dimension has been turned off since.
      const settings = await this.dimensions.getSettings();
      if (classId && settings.classCategoryId) {
        out.push({
          categoryId: settings.classCategoryId,
          optionId: Number(classId),
        });
      }
      if (locationId && settings.locationCategoryId) {
        out.push({
          categoryId: settings.locationCategoryId,
          optionId: Number(locationId),
        });
      }
      return out;
    }
    const pairs: Array<[Dimension, number | null | undefined]> = [
      ['class', classId],
      ['location', locationId],
    ];
    for (const [dimension, optionId] of pairs) {
      if (!optionId) continue;
      const categoryId =
        await this.dimensions.getDimensionCategoryId(dimension);
      const options = await this.dimensions.getOptions(dimension);
      if (!options.some((o: any) => o.id === Number(optionId))) {
        throw bankFeedError(BankFeedError.BANK_FEED_SPLIT_LINE_INVALID, {
          [`${dimension}Id`]: optionId,
        });
      }
      out.push({ categoryId, optionId: Number(optionId) });
    }
    return out;
  }
}
