import { BaseModel } from '@/models/Model';

/** Evenbooks M7-3d: a standard mileage rate in force from `effectiveFrom`. */
export class ObMileageRate extends BaseModel {
  effectiveFrom!: Date | string;
  /** DECIMAL(13,4), read as a string. */
  ratePerMile!: string | number;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;

  static get tableName() {
    return 'ob_mileage_rates';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
