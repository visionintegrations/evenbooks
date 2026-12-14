import { BaseModel } from '@/models/Model';

/** Evenbooks C3: a saved report customisation (Custom reports tab). */
export class ObSavedReport extends BaseModel {
  name!: string;
  reportType!: string;
  options!: Record<string, unknown> | null;
  createdBy!: number | null;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_saved_reports';
  }

  static get jsonAttributes() {
    return ['options'];
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
