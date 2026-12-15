import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { Account } from '@/modules/Accounts/models/Account.model';
import {
  BILLABLE_INCOME_ACCOUNT_NAME,
  BILLABLE_INCOME_ACCOUNT_SLUG,
  BILLABLE_SETTINGS_GROUP,
  BillableError,
  billableError,
  fromMilli,
  isIncomeAccountType,
  parseMarkupPercent,
  resolveTripIncomeAccountId,
} from './Billables.utils';

/** The M7-3d mileage settings group (kept here so Billables does not import Mileage). */
const MILEAGE_SETTINGS_GROUP_KEY = 'ob_mileage';

export interface BillableSettings {
  enabled: boolean;
  defaultMarkupPercent: number;
  incomeAccountId: number | null;
  /** Effective markup account: the income account unless set separately. */
  markupAccountId: number | null;
}

export interface EditBillableSettings {
  enabled?: boolean;
  defaultMarkupPercent?: number;
  incomeAccountId?: number | null;
  markupAccountId?: number | null;
}

const asBool = (v: unknown) =>
  v === true || v === 1 || v === '1' || v === 'true';
const asId = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Evenbooks M7-3b: settings group `ob_billable` (Settings → Expenses). */
@Injectable()
export class BillableSettingsService {
  constructor(
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: (
      trx?: Knex.Transaction,
    ) => Promise<SettingsStore>,
    private readonly tenancyContext: TenancyContext,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
  ) {}

  public async getSettings(trx?: Knex.Transaction): Promise<BillableSettings> {
    const store = await this.settingsStore(trx);
    const read = (key: string) =>
      store.get({ group: BILLABLE_SETTINGS_GROUP, key });
    const pct = Number(read('default_markup_percent'));
    const incomeAccountId = asId(read('income_account_id'));
    return {
      enabled: asBool(read('enabled')),
      defaultMarkupPercent:
        Number.isFinite(pct) && pct >= 0 && pct <= 1000 ? pct : 0,
      incomeAccountId,
      markupAccountId: asId(read('markup_account_id')) ?? incomeAccountId,
    };
  }

  /**
   * M7-3d-c: the account a billed trip credits: `ob_mileage.billable_income_account_id` while it
   * is still an income or other-income account, else the billable expense income account.
   */
  public async tripIncomeAccountId(trx?: Knex.Transaction) {
    const store = await this.settingsStore(trx);
    const own = asId(
      store.get({
        group: MILEAGE_SETTINGS_GROUP_KEY,
        key: 'billable_income_account_id',
      }),
    );
    const account = own
      ? await this.accountModel().query(trx).findById(own)
      : null;
    return resolveTripIncomeAccountId(
      account as any,
      (await this.getSettings(trx)).incomeAccountId,
    );
  }

  private async assertIncomeAccount(id: number) {
    const account = await this.accountModel().query().findById(id);
    if (!account || !isIncomeAccountType(account.accountType)) {
      throw billableError(BillableError.BILLABLE_ACCOUNT_INVALID, { id });
    }
  }

  /** Finds or creates the "Billable Expense Income" account. */
  private async ensureIncomeAccount(): Promise<number> {
    const found = await this.accountModel()
      .query()
      .findOne('slug', BILLABLE_INCOME_ACCOUNT_SLUG);
    if (found) return found.id;
    const meta = await this.tenancyContext.getTenantMetadata();
    const created = await this.accountModel()
      .query()
      .insertAndFetch({
        name: BILLABLE_INCOME_ACCOUNT_NAME,
        slug: BILLABLE_INCOME_ACCOUNT_SLUG,
        accountType: 'income',
        description: '',
        active: true,
        index: 1,
        predefined: false,
        currencyCode: meta?.baseCurrency,
      } as any);
    return created.id;
  }

  public async editSettings(
    dto: EditBillableSettings,
  ): Promise<BillableSettings> {
    const current = await this.getSettings();
    const pctMilli =
      dto.defaultMarkupPercent !== undefined
        ? parseMarkupPercent(dto.defaultMarkupPercent)
        : null;
    if (dto.incomeAccountId)
      await this.assertIncomeAccount(dto.incomeAccountId);
    if (dto.markupAccountId)
      await this.assertIncomeAccount(dto.markupAccountId);

    const enabled = dto.enabled ?? current.enabled;
    let incomeAccountId =
      dto.incomeAccountId !== undefined
        ? asId(dto.incomeAccountId)
        : current.incomeAccountId;
    if (enabled && !incomeAccountId) {
      incomeAccountId = await this.ensureIncomeAccount();
    }
    const store = await this.settingsStore();
    const set = (key: string, value: unknown) =>
      store.set({ group: BILLABLE_SETTINGS_GROUP, key, value });
    set('enabled', enabled ? '1' : '0');
    if (pctMilli !== null)
      set('default_markup_percent', String(fromMilli(pctMilli)));
    if (incomeAccountId) set('income_account_id', String(incomeAccountId));
    if (dto.markupAccountId !== undefined) {
      const m = asId(dto.markupAccountId);
      // Same as income = no separate markup account.
      set('markup_account_id', m && m !== incomeAccountId ? String(m) : '');
    }
    await store.save();
    return this.getSettings();
  }
}
