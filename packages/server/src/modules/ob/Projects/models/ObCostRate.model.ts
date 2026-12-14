import { BaseModel } from '@/models/Model';

/** Evenbooks M7.2: an effective-dated labor cost rate per hour for a worker. */
export class ObCostRate extends BaseModel {
  workerType!: 'employee' | 'vendor';
  workerId!: number;
  costRate!: number | string;
  effectiveFrom!: Date | string;

  static get tableName() {
    return 'ob_cost_rates';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
