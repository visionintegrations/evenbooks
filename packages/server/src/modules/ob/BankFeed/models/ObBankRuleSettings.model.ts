import { BaseModel } from '@/models/Model';
import type { RuleSplit } from '../posting.utils';

/** Evenbooks C1: QuickBooks-style settings of an engine bank rule (1:1). */
export class ObBankRuleSettings extends BaseModel {
  bankRuleId!: number;
  action!: 'assign' | 'exclude';
  autoAdd!: boolean;
  payeeId?: number | null;
  classId?: number | null;
  locationId?: number | null;
  splitMode!: 'none' | 'percent' | 'amount';
  splits?: RuleSplit[] | null;

  static get tableName() {
    return 'ob_bank_rule_settings';
  }

  static get jsonAttributes() {
    return ['splits'];
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
