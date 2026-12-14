import { BaseModel } from '@/models/Model';

/** Evenbooks M7.4a: a record/form type a custom field is used for. */
export class ObCustomFieldTarget extends BaseModel {
  fieldId!: number;
  entityType!: string;
  printOnForm!: boolean;

  static get tableName() {
    return 'ob_custom_field_targets';
  }

  get timestamps() {
    return [];
  }
}
