import { BaseModel } from '@/models/Model';
import type { BudgetInterval, BudgetSubdivision } from '../budgetMath';

/** Evenbooks M7.4c: interval, subdivision and fiscal year of a budget. */
export class ObBudgetSetting extends BaseModel {
  budgetId!: number;
  interval!: BudgetInterval;
  subdivideBy!: BudgetSubdivision;
  fiscalYear!: number;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_budget_settings';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
