import { BaseModel } from '@/models/Model';

/**
 * Evenbooks M7.4c: one monthly budget amount per account and subdivision
 * (`subdivisionId` 0 = not subdivided). Never posts to the ledger.
 */
export class ObBudgetLine extends BaseModel {
  budgetId!: number;
  accountId!: number;
  month!: string;
  subdivisionId!: number;
  amount!: string | number;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_budget_lines';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
