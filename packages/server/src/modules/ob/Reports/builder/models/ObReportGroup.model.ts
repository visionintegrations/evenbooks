import { BaseModel } from '@/models/Model';

/** Evenbooks M7.4d: a group (folder) of saved reports. */
export class ObReportGroup extends BaseModel {
  name!: string;
  createdBy!: number | null;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_report_groups';
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
