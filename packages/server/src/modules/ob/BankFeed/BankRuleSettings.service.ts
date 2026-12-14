import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { BankRule } from '@/modules/BankRules/models/BankRule';
import { UncategorizedBankTransaction } from '@/modules/BankingTransactions/models/UncategorizedBankTransaction';
import { bankRulesMatchTransaction } from '@/modules/BankingTranasctionsRegonize/_utils';
import { BankFeedError, bankFeedError } from './BankFeed.errors';
import { BankFeedCommonService } from './BankFeedCommon.service';
import { ObBankRuleSettings } from './models/ObBankRuleSettings.model';
import { BankRuleSettingsDto, TestBankRuleDto } from './dtos/BankFeed.dto';
import { allocateRuleSplit } from './posting.utils';

const DEFAULTS = {
  action: 'assign' as const,
  autoAdd: false,
  payeeId: null,
  classId: null,
  locationId: null,
  splitMode: 'none' as const,
  splits: [],
};

/** Evenbooks C1: QuickBooks rule options on top of engine bank rules, and "Test rule". */
@Injectable()
export class BankRuleSettingsService {
  constructor(
    private readonly common: BankFeedCommonService,
    @Inject(BankRule.name)
    private readonly ruleModel: TenantModelProxy<typeof BankRule>,
    @Inject(ObBankRuleSettings.name)
    private readonly settingsModel: TenantModelProxy<typeof ObBankRuleSettings>,
    @Inject(UncategorizedBankTransaction.name)
    private readonly uncategorizedModel: TenantModelProxy<
      typeof UncategorizedBankTransaction
    >,
  ) {}

  private shape(s?: ObBankRuleSettings | null) {
    if (!s) return { ...DEFAULTS };
    return {
      action: s.action,
      autoAdd: !!s.autoAdd,
      payeeId: s.payeeId ?? null,
      classId: s.classId ?? null,
      locationId: s.locationId ?? null,
      splitMode: s.splitMode,
      splits: s.splits || [],
    };
  }

  /** Engine rules in priority order, each with its Evenbooks settings. */
  public async list() {
    const rules = await this.ruleModel()
      .query()
      .withGraphFetched('conditions')
      .modify('inPriorityOrder');
    const settings = await this.settingsModel().query();
    const byRule = new Map(settings.map((s) => [s.bankRuleId, s]));
    return {
      bankRules: rules.map((r) => ({
        ...r,
        settings: this.shape(byRule.get(r.id)),
      })),
    };
  }

  public async get(ruleId: number) {
    const rule = await this.ruleModel().query().findById(ruleId);
    if (!rule) throw bankFeedError(BankFeedError.BANK_FEED_RULE_NOT_FOUND);
    const s = await this.settingsModel()
      .query()
      .findOne({ bankRuleId: ruleId });
    return this.shape(s);
  }

  public async save(ruleId: number, dto: BankRuleSettingsDto) {
    const rule = await this.ruleModel().query().findById(ruleId);
    if (!rule) throw bankFeedError(BankFeedError.BANK_FEED_RULE_NOT_FOUND);
    const splits = dto.splitMode === 'none' ? [] : dto.splits || [];
    if (dto.splitMode !== 'none') {
      // Validate the split shape against a nominal amount (percent must total 100; amount needs one
      // remainder line). Real amounts are checked when a line is posted.
      const probe = allocateRuleSplit(
        dto.splitMode,
        splits,
        dto.splitMode === 'amount'
          ? splits.reduce(
              (a, s) => a + Math.round(Number(s.amount || 0) * 1000),
              0,
            ) + 1000
          : 100000,
      );
      if (!probe)
        throw bankFeedError(BankFeedError.BANK_FEED_RULE_SPLIT_INVALID);
      await this.common.getCategoryAccounts(
        splits.map((s) => s.accountId),
        rule.applyIfAccountId ?? 0,
      );
      for (const s of splits) {
        await this.common.trackingFor(s.classId, s.locationId);
      }
    }
    await this.common.trackingFor(dto.classId, dto.locationId);
    const row = {
      action: dto.action,
      autoAdd: dto.autoAdd,
      payeeId: dto.payeeId ?? null,
      classId: dto.classId ?? null,
      locationId: dto.locationId ?? null,
      splitMode: dto.splitMode,
      splits,
    };
    const existing = await this.settingsModel()
      .query()
      .findOne({ bankRuleId: ruleId });
    if (existing) {
      await this.settingsModel()
        .query()
        .findById(existing.id)
        .patch(row as any);
    } else {
      await this.settingsModel()
        .query()
        .insert({ bankRuleId: ruleId, ...row } as any);
    }
    return this.get(ruleId);
  }

  /** "Test rule": how many For review lines the conditions would match. */
  public async test(dto: TestBankRuleDto) {
    const lines = await this.uncategorizedModel()
      .query()
      .modify('notExcluded')
      .modify('notCategorized')
      .onBuild((q) => {
        if (dto.applyIfAccountId) q.where('accountId', dto.applyIfAccountId);
      })
      .limit(5000);
    const probe = {
      id: 0,
      order: 0,
      applyIfAccountId: dto.applyIfAccountId ?? null,
      applyIfTransactionType: dto.applyIfTransactionType,
      conditionsType: dto.conditionsType,
      conditions: dto.conditions,
    } as unknown as BankRule;
    const matched = lines.filter((line) =>
      bankRulesMatchTransaction(line, [probe]),
    );
    return {
      matched: matched.length,
      sample: matched.slice(0, 10).map((l) => ({
        id: l.id,
        date: l.date,
        description: l.description,
        amount: l.amount,
      })),
    };
  }
}
