import { BaseModel } from '@/models/Model';

/** Evenbooks M8-FX R8: a revaluation run (journal at `date`, reversal at `reversalDate`). */
export class ObFxRevaluation extends BaseModel {
  date!: string | Date;
  reversalDate!: string | Date;
  /** = date while posted, null once voided (unique: one posted run per date). */
  postedDate?: string | Date | null;
  journalType!: string;
  reversalType!: string;
  /** DECIMAL(19,3) as a string from the driver. */
  gainLoss!: string | number;
  /** JSON text: { currency: rate }. */
  rates!: string;
  /** JSON text: the per-item computation. */
  lines?: string | null;
  userId?: number | null;
  voidedAt?: string | Date | null;
  voidedBy?: number | null;

  static get tableName() {
    return 'ob_fx_revaluations';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
