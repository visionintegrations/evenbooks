import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import {
  BILL_APPROVAL_SETTINGS_GROUP,
  BillApprovalSettings,
  DEFAULT_BILL_APPROVAL_SETTINGS,
  normalizeThreshold,
} from './BillApprovals.rules';
import { UpdateBillApprovalSettingsDto } from './dtos/BillApprovals.dto';

const asBool = (v: unknown, fallback: boolean) =>
  v === undefined || v === null || v === ''
    ? fallback
    : v === true || v === 1 || v === '1' || v === 'true';

/** Evenbooks M7.4b: Settings -> Expenses -> Bill approval (settings group `ob_bill_approval`). */
@Injectable()
export class BillApprovalsSettingsService {
  constructor(
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: (
      trx?: Knex.Transaction,
    ) => Promise<SettingsStore>,
    private readonly tenancyContext: TenancyContext,
  ) {}

  /**
   * The settings plus the org's base currency, for the gate: a bill in the base currency is measured
   * at rate 1 whatever exchange rate the request carried.
   */
  async read(trx?: Knex.Transaction): Promise<BillApprovalSettings> {
    const [stored, meta] = await Promise.all([
      this.stored(trx),
      this.tenancyContext.getTenantMetadata(),
    ]);
    return { ...stored, baseCurrency: meta?.baseCurrency ?? null };
  }

  /** The stored settings group only (what the settings API returns). */
  async stored(trx?: Knex.Transaction): Promise<BillApprovalSettings> {
    const store = await this.settingsStore(trx);
    const get = (key: string) =>
      store.get({ group: BILL_APPROVAL_SETTINGS_GROUP, key });
    const threshold = get('threshold');
    let normalized = DEFAULT_BILL_APPROVAL_SETTINGS.threshold;
    try {
      if (threshold !== undefined && threshold !== null && threshold !== '') {
        normalized = normalizeThreshold(threshold);
      }
    } catch {
      normalized = DEFAULT_BILL_APPROVAL_SETTINGS.threshold;
    }
    return {
      enabled: asBool(get('enabled'), DEFAULT_BILL_APPROVAL_SETTINGS.enabled),
      threshold: normalized,
      allowSelfApproval: asBool(
        get('allow_self_approval'),
        DEFAULT_BILL_APPROVAL_SETTINGS.allowSelfApproval,
      ),
    };
  }

  async update(dto: UpdateBillApprovalSettingsDto) {
    const threshold =
      dto.threshold !== undefined ? normalizeThreshold(dto.threshold) : null;
    const store = await this.settingsStore();
    const set = (key: string, value: unknown) =>
      store.set({ group: BILL_APPROVAL_SETTINGS_GROUP, key, value });
    if (dto.enabled !== undefined) set('enabled', !!dto.enabled);
    if (threshold !== null) set('threshold', threshold);
    if (dto.allowSelfApproval !== undefined) {
      set('allow_self_approval', !!dto.allowSelfApproval);
    }
    await store.save();
    return this.stored();
  }
}
