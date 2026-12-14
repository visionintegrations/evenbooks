import { BaseModel } from '@/models/Model';

/** Evenbooks M7.4a: a custom field definition. */
export class ObCustomField extends BaseModel {
  name!: string;
  activeName!: string | null;
  dataType!: string;
  options!: string[] | null;
  active!: boolean;
  sortOrder!: number;
  createdBy!: number | null;
  createdAt?: Date;
  updatedAt?: Date;

  static get tableName() {
    return 'ob_custom_fields';
  }

  static get jsonAttributes() {
    return ['options'];
  }

  get timestamps() {
    return ['createdAt', 'updatedAt'];
  }
}
