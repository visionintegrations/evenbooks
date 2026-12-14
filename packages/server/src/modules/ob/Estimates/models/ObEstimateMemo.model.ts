import { BaseModel } from '@/models/Model';

/** Evenbooks M3: internal memo of an estimate (never shown to the customer). */
export class ObEstimateMemo extends BaseModel {
  estimateId!: number;
  memo?: string | null;

  static get tableName() {
    return 'ob_estimate_memos';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
